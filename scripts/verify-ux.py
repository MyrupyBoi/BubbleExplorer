#!/usr/bin/env python3
"""Self-cleaning Playwright E2E user-journey verifier for BubbleExplorer.

Usage:
  python3 scripts/verify-ux.py
  python3 scripts/verify-ux.py --url http://127.0.0.1:5173
  python3 scripts/verify-ux.py --screenshots /tmp/bubble-ux-check

When --url is omitted, this script spawns its own isolated Vite dev server
backed by a temporary XDG_CONFIG_HOME/XDG_DATA_HOME directory, runs the full
user-journey matrix at 1280x820 and 960x660, and removes all temporary data
before exiting.
"""

from __future__ import annotations

import argparse
import hashlib
import os
import shutil
import signal
import socket
import struct
import subprocess
import sys
import tempfile
import time
import urllib.request
import zipfile
import zlib
from pathlib import Path
from typing import Optional

from playwright.sync_api import Page, sync_playwright


REPO_ROOT = Path(__file__).resolve().parent.parent


def find_free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def wait_for_server(url: str, timeout_s: float = 20.0) -> None:
    deadline = time.time() + timeout_s
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(url, timeout=1.5) as resp:
                if resp.status < 500:
                    return
        except Exception:
            time.sleep(0.25)
    raise RuntimeError(f"Timed out waiting for Vite server at {url}")


def make_png_bytes(width: int = 64, height: int = 48) -> bytes:
    """Create a valid RGB PNG using only Python stdlib."""
    raw_rows = bytearray()
    for y in range(height):
        raw_rows.append(0)  # filter byte: None
        for x in range(width):
            r = int(40 + (x / max(1, width - 1)) * 150)
            g = int(12 + (y / max(1, height - 1)) * 50)
            b = int(95 + ((x + y) / max(1, width + height - 2)) * 155)
            raw_rows.extend((r, g, b))

    def chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=6)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", idat) + chunk(b"IEND", b"")


def build_sandbox(root: Path) -> dict[str, Path]:
    (root / "Projects" / "Alpha").mkdir(parents=True)
    (root / "Projects" / "Beta").mkdir(parents=True)
    (root / "EmptyFolder").mkdir(parents=True)
    large = root / "LargeFolder"
    large.mkdir(parents=True)

    (root / "Projects" / "Alpha" / "alpha.ts").write_text("export const alpha = true;\n", encoding="utf-8")
    (root / "Projects" / "Beta" / "beta.md").write_text("# Beta\n", encoding="utf-8")
    (root / "notes.md").write_text("# BubbleExplorer Notes\n\nObsidian & purple.\n", encoding="utf-8")
    (root / "readme.txt").write_text("Hello from BubbleExplorer E2E sandbox!\n", encoding="utf-8")
    (root / "config.json").write_text('{\n  "theme": "obsidian-purple",\n  "focus": "6-oclock"\n}\n', encoding="utf-8")
    (root / "script.ts").write_text("export function greet(name: string) { return `hi ${name}`; }\n", encoding="utf-8")
    (root / ".env").write_text("MODE=verify\n", encoding="utf-8")

    sample_png = root / "sample.png"
    sample_png.write_bytes(make_png_bytes())

    (root / "icon.svg").write_text(
        "<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 120 120'>"
        "<defs><radialGradient id='g' cx='32%' cy='30%' r='70%'>"
        "<stop offset='0%' stop-color='#f3e8ff'/><stop offset='50%' stop-color='#a855f7'/>"
        "<stop offset='100%' stop-color='#581c87'/></radialGradient></defs>"
        "<circle cx='60' cy='60' r='54' fill='url(#g)'/></svg>",
        encoding="utf-8",
    )

    for i in range(1, 26):
        (large / f"file_{i}.txt").write_text(f"item {i}\n", encoding="utf-8")

    return {"root": root, "sample_png": sample_png, "large": large}


def find_chrome_executable() -> Optional[str]:
    for candidate in ("/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"):
        if os.path.isfile(candidate):
            return candidate
    return None


def check_bubbles_hidden_above_parent(page: Page, context: str) -> None:
    info = page.evaluate(
        """() => {
            const parentTop = document.querySelector('.center-bubble').getBoundingClientRect().top;
            const bubbles = Array.from(document.querySelectorAll('.orbit-bubble')).map(el => {
                const r = el.getBoundingClientRect();
                const cs = getComputedStyle(el);
                return { above: r.top + r.height / 2 <= parentTop, opacity: Number(cs.opacity), vis: cs.visibility };
            });
            return {
                above: bubbles.filter(b => b.above).length,
                shown: bubbles.filter(b => b.vis === 'visible').length,
                leaks: bubbles.filter(b => b.above && (b.opacity > 0 || b.vis !== 'hidden')),
            };
        }"""
    )
    assert info["above"] > 0, f"[{context}] Expected bubbles above the parent to check: {info}"
    assert info["shown"] >= 3, f"[{context}] Expected visible bubbles around the parent: {info}"
    assert not info["leaks"], f"[{context}] Bubbles still visible above the parent: {info['leaks']}"


def check_ring_rolls_along_orbit(page: Page, wheel_delta: int, context: str) -> None:
    """Scroll one notch and sample every frame: bubbles must follow the ellipse, never cut across it."""
    page.mouse.move(640, 300)
    page.evaluate(
        """() => {
            window.__ringFrames = [];
            const until = performance.now() + 900;
            const sample = () => {
                const ring = document.querySelector('.orbit-ring-outer');
                const rx = Number(ring.getAttribute('rx')), ry = Number(ring.getAttribute('ry'));
                window.__ringFrames.push(Array.from(document.querySelectorAll('.orbit-bubble')).map(el => {
                    const [, x, y] = el.style.transform.match(/translate\\(([-\\d.e]+)px, ([-\\d.e]+)px\\)/);
                    return {
                        x: x / rx, y: y / ry, focused: el.classList.contains('is-focused'),
                        visible: getComputedStyle(el).visibility === 'visible', name: el.dataset.tooltip,
                    };
                }));
                if (performance.now() < until) requestAnimationFrame(sample);
            };
            requestAnimationFrame(sample);
        }"""
    )
    page.mouse.wheel(0, wheel_delta)
    page.wait_for_timeout(1000)
    frames = page.evaluate("() => window.__ringFrames")
    for frame in frames:
        for b in frame:
            assert abs(b["x"] ** 2 + b["y"] ** 2 - 1) < 0.01, f"[{context}] Bubble left the ring: {b}"
        assert any(b["visible"] and b["x"] < -0.2 for b in frame), f"[{context}] Left side empty: {frame}"
        assert any(b["visible"] and b["x"] > 0.2 for b in frame), f"[{context}] Right side empty: {frame}"

    first = next(b for b in frames[0] if b["focused"])
    last = next(b for b in frames[-1] if b["focused"])
    assert abs(last["x"]) < 0.01 and last["y"] > 0.99, f"[{context}] Focus did not settle at 6 o'clock: {last}"
    assert first["name"] != last["name"], f"[{context}] Scrolling did not change the focused item"
    # The newly focused bubble arrives from the right on scroll down, from the left on scroll up.
    arriving = [b["x"] for f in frames for b in f if b["focused"] and abs(b["x"]) > 0.02 and b["name"] == last["name"]]
    side = 1 if wheel_delta > 0 else -1
    assert arriving and all(x * side > 0 for x in arriving), f"[{context}] Wrong arrival side: {arriving}"


def navigate_via_address_bar(page: Page, path_str: str) -> None:
    page.keyboard.press("Control+l")
    inp = page.locator("input.address-input")
    inp.wait_for(state="visible", timeout=5000)
    inp.fill(path_str)
    inp.press("Enter")
    # The breadcrumbs change once the folder is listed. Until then, keys still act on the folder before.
    page.wait_for_function(
        "name => [...document.querySelectorAll('.breadcrumb-strip button')].at(-1)?.textContent.trim() === name",
        arg=Path(path_str).name,
        timeout=10000,
    )
    page.wait_for_timeout(350)


def check_no_native_titles(page: Page, context: str) -> None:
    leaks = page.evaluate(
        """() => Array.from(document.querySelectorAll('[title]'))
            .filter(el => el.getAttribute('title')?.trim())
            .map(el => ({ tag: el.tagName, cls: el.className, title: el.getAttribute('title') }))"""
    )
    assert not leaks, f"Native title leak(s) found in {context}: {leaks}"


def check_tooltip_visible_and_clamped(page: Page, selector: str, expect_substr: Optional[str] = None) -> None:
    loc = page.locator(selector).first
    loc.hover()
    tip = page.locator(".bubble-tooltip.is-visible")
    tip.wait_for(state="visible", timeout=3000)
    box = tip.bounding_box()
    vp = page.viewport_size
    assert box is not None and vp is not None, f"Missing tooltip bounding box for {selector}"
    assert box["x"] >= 0 and box["y"] >= 0, f"Tooltip clipped top/left for {selector}: {box}"
    assert box["x"] + box["width"] <= vp["width"] + 1, f"Tooltip clipped right for {selector}: {box}"
    assert box["y"] + box["height"] <= vp["height"] + 1, f"Tooltip clipped bottom for {selector}: {box}"
    if expect_substr:
        text = tip.inner_text()
        assert expect_substr.lower() in text.lower(), f"Expected '{expect_substr}' in tooltip '{text}'"
    page.mouse.move(1, 1)
    page.wait_for_timeout(120)


def check_action_hud_single_line(page: Page, label: str) -> None:
    hud = page.locator("footer.action-hud")
    box = hud.bounding_box()
    assert box is not None, "Action HUD not visible"
    assert box["height"] <= 52, f"Action HUD wrapped onto multiple lines at {label}: height={box['height']}"


def check_breadcrumb_no_overlap(page: Page, label: str) -> None:
    overlap = page.evaluate(
        """() => {
            const strip = document.querySelector('.breadcrumb-strip');
            const actions = document.querySelector('.address-bar-actions');
            if (!strip || !actions) return null;
            const s = strip.getBoundingClientRect();
            const a = actions.getBoundingClientRect();
            return { ox: Math.max(0, s.right - a.left), stripRight: s.right, actionsLeft: a.left };
        }"""
    )
    assert overlap is not None, "Missing breadcrumb/actions elements"
    assert overlap["ox"] <= 1.0, f"Breadcrumb overlaps address actions at {label}: {overlap}"


def maybe_shot(page: Page, shots_dir: Optional[Path], name: str) -> None:
    if shots_dir:
        page.screenshot(path=str(shots_dir / name))


def run_suite(base_url: str, sandbox_root: Path, shots_dir: Optional[Path]) -> None:
    sample_png = sandbox_root / "sample.png"
    expected_sha = hashlib.sha256(sample_png.read_bytes()).hexdigest()
    chrome_path = find_chrome_executable()

    page_errors: list[str] = []
    console_errors: list[str] = []
    failed_requests: list[str] = []

    with sync_playwright() as p:
        launch_args = ["--no-sandbox", "--disable-dev-shm-usage"]
        browser = p.chromium.launch(
            executable_path=chrome_path,
            headless=True,
            args=launch_args,
        )
        context = browser.new_context(viewport={"width": 1280, "height": 820})
        page = context.new_page()

        page.on("pageerror", lambda exc: page_errors.append(str(exc)))
        page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
        page.on(
            "response",
            lambda res: failed_requests.append(f"{res.status} {res.url}")
            if res.status >= 400 and "favicon" not in res.url
            else None,
        )

        # 1. Boot at This PC & theme invariants
        page.goto(base_url, wait_until="networkidle")
        page.locator(".orbit-stage").wait_for(state="visible", timeout=10000)
        page.wait_for_timeout(350)

        bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
        assert bg == "rgb(0, 0, 0)", f"Expected #000000 body bg, got {bg}"
        brand_border = page.evaluate("() => getComputedStyle(document.querySelector('.titlebar-brand')).borderTopColor")
        assert "255, 255, 255" not in brand_border, f"Unthemed white border on .titlebar-brand: {brand_border}"
        check_no_native_titles(page, "This PC")
        maybe_shot(page, shots_dir, "01_this_pc_1280x820.png")

        # This PC holds very few drives: they repeat around the ring and roll along it
        drives = page.evaluate(
            "() => new Set(Array.from(document.querySelectorAll('.orbit-bubble')).map(b => b.dataset.tooltip)).size"
        )
        assert 2 <= drives <= 4, f"Expected a small This PC listing to exercise looping, got {drives} drives"
        assert page.locator(".orbit-bubble").count() == 10, "Small folders should fill the whole ring"
        check_bubbles_hidden_above_parent(page, "This PC")
        for delta in (120, 120, -120, -120, -120):
            check_ring_rolls_along_orbit(page, delta, f"This PC wheel {delta}")
        check_bubbles_hidden_above_parent(page, "This PC after scroll")

        # 2. Hover hints audit on main chrome
        check_tooltip_visible_and_clamped(page, ".titlebar-brand", "BubbleExplorer")
        check_tooltip_visible_and_clamped(page, "button.tab-new-btn", "New tab")
        check_tooltip_visible_and_clamped(page, ".filter-pill input", "Quick filter")
        check_tooltip_visible_and_clamped(page, "button[aria-label^='Settings']", "Settings")

        # 3. Navigate via Address Bar, History & Tabs
        navigate_via_address_bar(page, str(sandbox_root))
        page.locator("text=EmptyFolder").first.wait_for(state="visible", timeout=5000)
        check_action_hud_single_line(page, "1280x820 orbit")
        check_bubbles_hidden_above_parent(page, "1280x820 orbit")
        page.mouse.move(640, 300)
        page.mouse.wheel(0, 120)
        page.wait_for_timeout(500)
        check_bubbles_hidden_above_parent(page, "1280x820 orbit after scroll")
        page.mouse.wheel(0, -120)
        page.wait_for_timeout(500)
        maybe_shot(page, shots_dir, "02_sandbox_orbit_1280x820.png")

        # Double-clicking a side bubble opens that bubble, even though the ring rolls after the first click
        box = page.locator(".orbit-bubble:not(.is-focused)", has_text="Projects").first.bounding_box()
        assert box is not None
        page.mouse.dblclick(box["x"] + box["width"] / 2, box["y"] + box["height"] / 3, delay=40)
        page.wait_for_timeout(500)
        assert page.locator(".center-bubble-title").inner_text() == "Projects"
        page.keyboard.press("Alt+ArrowLeft")
        page.wait_for_timeout(400)

        # Pin / unpin & Recent deduplication
        page.locator("button[aria-label^='Pin folder']").click()
        page.wait_for_timeout(250)
        recent_has_sandbox = page.evaluate(
            """(label) => {
                const section = Array.from(document.querySelectorAll('.qa-section'))
                    .find(s => s.getAttribute('aria-label') === 'Recent Folders');
                return section ? section.innerText.includes(label) : false;
            }""",
            sandbox_root.name,
        )
        assert not recent_has_sandbox, "Pinned folder should not also appear in Recent section"
        # Wait for toast check: toast must be in bottom-right, not overlapping address bar
        toast_box = page.locator(".toast-banner").bounding_box()
        if toast_box:
            addr_box = page.locator(".address-bar").bounding_box()
            assert addr_box is not None and toast_box["y"] > addr_box["y"] + addr_box["height"], (
                f"Toast overlaps address bar: toast={toast_box}, addr={addr_box}"
            )
        page.locator(".qa-unpin-btn").first.click(force=True)
        page.wait_for_timeout(200)

        # Back / Forward & Multi-tab
        page.keyboard.press("Alt+ArrowLeft")
        page.wait_for_timeout(250)
        assert "This PC" in page.locator(".center-bubble-title").inner_text()
        page.keyboard.press("Alt+ArrowRight")
        page.wait_for_timeout(250)
        page.keyboard.press("Control+t")
        page.wait_for_timeout(200)
        assert page.locator("[role='tab']").count() == 2
        page.keyboard.press("Control+w")
        page.wait_for_timeout(200)
        assert page.locator("[role='tab']").count() == 1

        # 4. View modes, natural sort & thumbnails
        page.keyboard.press("Control+2")
        page.locator("table.details-table").wait_for(state="visible", timeout=5000)
        check_action_hud_single_line(page, "1280x820 details")
        check_tooltip_visible_and_clamped(page, "button.details-parent-btn", "Parent folder")
        check_tooltip_visible_and_clamped(page, "tbody button.details-check-btn", "Select item")
        maybe_shot(page, shots_dir, "03_details_1280x820.png")

        # Natural sort inside LargeFolder
        navigate_via_address_bar(page, str(sandbox_root / "LargeFolder"))
        names = page.evaluate(
            """() => Array.from(document.querySelectorAll('.details-item-name')).map(el => el.textContent?.trim())"""
        )
        assert names.index("file_2.txt") < names.index("file_10.txt"), f"Natural sort failed: {names[:12]}"
        navigate_via_address_bar(page, str(sandbox_root))

        # Grid view thumbnail object-fit contain
        page.keyboard.press("Control+3")
        page.locator(".grid-view-list").wait_for(state="visible", timeout=5000)
        page.wait_for_timeout(450)
        thumb_fit = page.evaluate(
            """() => {
                const img = document.querySelector('.grid-card-thumb');
                return img ? getComputedStyle(img).objectFit : null;
            }"""
        )
        assert thumb_fit == "contain", f"Expected grid thumbnail object-fit: contain, got {thumb_fit}"
        maybe_shot(page, shots_dir, "04_grid_1280x820.png")

        # 5. Context menu bottom-right clamping + ArrowDown keyboard nav + Recycle Bin wording
        page.mouse.click(1240, 700, button="right")
        menu = page.locator(".context-menu")
        menu.wait_for(state="visible", timeout=3000)
        mbox = menu.bounding_box()
        assert mbox is not None and mbox["x"] + mbox["width"] <= 1280 and mbox["y"] + mbox["height"] <= 820
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(120)
        active_role = page.evaluate("() => document.activeElement?.getAttribute('role')")
        assert active_role == "menuitem", f"Expected ArrowDown to focus menuitem, got role={active_role}"
        page.keyboard.press("Escape")
        page.wait_for_timeout(120)

        # 6. CRUD: New Folder, New File (.md), Rename validation, Duplicate
        page.keyboard.press("Control+Shift+n")
        dialog = page.locator(".explorer-dialog")
        dialog.wait_for(state="visible", timeout=3000)
        dialog.locator("input.dialog-input").fill("UXVerifyFolder")
        dialog.locator("button[type='submit']").click()
        page.wait_for_timeout(300)
        assert (sandbox_root / "UXVerifyFolder").is_dir()

        page.keyboard.press("Control+n")
        dialog.wait_for(state="visible", timeout=3000)
        dialog.locator("button.dialog-template-pill", has_text=".md").click()
        dialog.locator("input.dialog-input").fill("verify-note.md")
        dialog.locator("button[type='submit']").click()
        page.wait_for_timeout(300)
        assert (sandbox_root / "verify-note.md").is_file()

        # Rename stem selection & invalid char / reserved name checks
        page.locator(".grid-card", has_text="verify-note.md").click()
        page.keyboard.press("F2")
        dialog.wait_for(state="visible", timeout=3000)
        sel = page.evaluate(
            """() => {
                const el = document.querySelector('.explorer-dialog input.dialog-input');
                return el ? el.value.slice(el.selectionStart, el.selectionEnd) : '';
            }"""
        )
        assert sel == "verify-note", f"Expected stem selection 'verify-note', got '{sel}'"
        dialog.locator("input.dialog-input").fill("bad?name.md")
        assert dialog.locator("button[type='submit']").is_disabled()
        dialog.locator("input.dialog-input").fill("CON")
        assert dialog.locator("button[type='submit']").is_disabled()
        dialog.locator("button", has_text="Cancel").click()
        page.wait_for_timeout(150)

        # Duplicate & Undo
        page.keyboard.press("Control+d")
        page.wait_for_timeout(300)
        assert (sandbox_root / "verify-note - Copy.md").is_file()
        page.keyboard.press("Control+z")
        page.wait_for_timeout(300)
        assert not (sandbox_root / "verify-note - Copy.md").exists()

        # 7. Copy/Paste cross-directory conflict resolution (Keep Both)
        (sandbox_root / "EmptyFolder" / "readme.txt").write_text("existing copy\n", encoding="utf-8")
        page.locator(".grid-card", has_text="readme.txt").click()
        page.keyboard.press("Control+c")
        page.wait_for_timeout(150)
        navigate_via_address_bar(page, str(sandbox_root / "EmptyFolder"))
        page.keyboard.press("Control+v")
        conflict = page.locator(".dialog-conflict")
        conflict.wait_for(state="visible", timeout=3000)
        conflict.locator("button", has_text="Keep Both").click()
        page.wait_for_timeout(350)
        assert (sandbox_root / "EmptyFolder" / "readme - Copy.txt").is_file()
        navigate_via_address_bar(page, str(sandbox_root))

        # 7b. Folder merge with a choice per file, then undo restores both sides
        merge_src = sandbox_root / "MergeSource" / "Album"
        merge_dest = sandbox_root / "MergeTarget" / "Album"
        for folder in (merge_src, merge_dest):
            folder.mkdir(parents=True)
        for name in ("one.txt", "two.txt"):
            (merge_src / name).write_text("incoming", encoding="utf-8")
            (merge_dest / name).write_text("existing", encoding="utf-8")
        (merge_dest / "keep.txt").write_text("keep", encoding="utf-8")
        navigate_via_address_bar(page, str(merge_src.parent))
        page.locator(".grid-card", has_text="Album").click()
        page.keyboard.press("Control+c")
        navigate_via_address_bar(page, str(merge_dest.parent))
        page.keyboard.press("Control+v")
        conflict.wait_for(state="visible", timeout=3000)
        rows = conflict.locator(".dialog-item-row")
        assert rows.count() == 2, f"Expected one conflict per file, got {rows.count()}"
        rows.filter(has_text="one.txt").locator(".dialog-choice-btn", has_text="Replace").click()
        rows.filter(has_text="two.txt").locator(".dialog-choice-btn", has_text="Skip").click()
        maybe_shot(page, shots_dir, "04b_conflict_per_file_1280x820.png")
        conflict.locator("button", has_text="Apply Choices").click()
        conflict.wait_for(state="hidden", timeout=3000)
        page.wait_for_timeout(350)
        assert (merge_dest / "one.txt").read_text() == "incoming"
        assert (merge_dest / "two.txt").read_text() == "existing"
        assert (merge_dest / "keep.txt").read_text() == "keep"
        page.keyboard.press("Control+z")
        page.wait_for_timeout(350)
        assert (merge_dest / "one.txt").read_text() == "existing"

        # 7c. Undo right after a permanent delete must not undo something older
        page.locator(".grid-card", has_text="Album").click()
        page.keyboard.press("F2")
        dialog.wait_for(state="visible", timeout=3000)
        dialog.locator("input.dialog-input").fill("Renamed")
        dialog.locator("button[type='submit']").click()
        page.wait_for_timeout(300)
        (merge_dest.parent / "doomed.txt").write_text("x", encoding="utf-8")
        page.keyboard.press("F5")
        page.locator(".grid-card", has_text="doomed.txt").click()
        page.keyboard.press("Shift+Delete")
        dialog.wait_for(state="visible", timeout=3000)
        dialog.locator("button", has_text="Delete Permanently").click()
        page.wait_for_timeout(300)
        page.keyboard.press("Control+z")
        page.wait_for_timeout(300)
        assert (merge_dest.parent / "Renamed").is_dir(), "Ctrl+Z after a delete undid the rename"
        navigate_via_address_bar(page, str(sandbox_root))

        # 8. Preview Pane (folder spacing + ZIP compress/preview/extract)
        page.keyboard.press("Alt+p")
        page.locator(".preview-pane").wait_for(state="visible", timeout=3000)
        page.locator(".grid-card", has_text="Projects").click()
        page.wait_for_timeout(350)
        folder_gap = page.evaluate(
            """() => {
                const el = document.querySelector('.preview-folder-summary');
                return el ? getComputedStyle(el).flexDirection : null;
            }"""
        )
        assert folder_gap == "column", f"Expected stacked preview folder summary, got {folder_gap}"

        page.locator(".grid-card", has_text="readme.txt").click()
        page.wait_for_timeout(200)
        page.keyboard.press("Control+Shift+z")
        page.wait_for_timeout(500)
        zip_path = sandbox_root / "readme.zip"
        assert zip_path.is_file(), "Expected readme.zip to be created"
        page.locator(".grid-card", has_text="readme.zip").click()
        page.wait_for_timeout(450)
        assert page.locator(".preview-archive-path-inner").count() >= 1
        maybe_shot(page, shots_dir, "05_preview_zip_1280x820.png")

        # Browse inside an archive and take one file out
        with zipfile.ZipFile(sandbox_root / "nested.zip", "w") as archive:
            archive.writestr("docs/deep/inner.txt", "inner")
            archive.writestr("docs/other.txt", "other")
        page.keyboard.press("F5")
        page.locator(".grid-card", has_text="nested.zip").click(button="right")
        page.get_by_role("menuitem", name="Browse Archive").click()
        archive_view = page.locator(".archive-dialog")
        archive_view.get_by_role("button", name="docs", exact=True).click()
        archive_view.get_by_role("button", name="deep", exact=True).wait_for(state="visible", timeout=3000)
        maybe_shot(page, shots_dir, "05b_archive_1280x820.png")
        check_no_native_titles(page, "archive browser")
        archive_view.get_by_label("Select deep").check()
        archive_view.get_by_role("button", name="Extract 1 Selected").click()
        page.locator(".grid-card", has_text="nested").nth(1).wait_for(state="visible", timeout=5000)
        assert (sandbox_root / "nested" / "docs" / "deep" / "inner.txt").read_text() == "inner"
        assert not (sandbox_root / "nested" / "docs" / "other.txt").exists(), "Extracted too much"

        # 9. Properties Modal + SHA-256 verification + zero horizontal overflow
        page.locator(".grid-card", has_text="sample.png").click()
        page.keyboard.press("Alt+Enter")
        props = page.locator(".properties-modal")
        props.wait_for(state="visible", timeout=3000)
        props.locator("button", has_text="Compute SHA-256").click()
        code_el = props.locator("code.props-checksum-value")
        code_el.wait_for(state="visible", timeout=5000)
        assert expected_sha in code_el.inner_text().strip().lower(), "SHA-256 mismatch"
        pbox = props.bounding_box()
        cbox = code_el.bounding_box()
        assert pbox is not None and cbox is not None
        assert cbox["x"] + cbox["width"] <= pbox["x"] + pbox["width"] + 1, (
            f"SHA-256 box overflows PropertiesModal: code={cbox}, modal={pbox}"
        )
        maybe_shot(page, shots_dir, "06_properties_sha256_1280x820.png")
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)

        # 10. Deep Search + Open location
        page.keyboard.press("Control+Shift+f")
        search = page.locator(".search-overlay")
        search.wait_for(state="visible", timeout=3000)
        search.locator("input.search-input").fill("*.ts")
        search.locator("input.search-input").press("Enter")
        search.locator(".search-result-row", has_text="alpha.ts").wait_for(state="visible", timeout=5000)
        maybe_shot(page, shots_dir, "07_deep_search_1280x820.png")
        search.get_by_label("Type").select_option("folder")
        search.locator(".search-empty-state", has_text="No matches").wait_for(state="visible", timeout=5000)
        search.get_by_label("Type").select_option("code")
        search.locator(".search-result-row", has_text="alpha.ts").locator("button", has_text="Open location").click()
        page.wait_for_timeout(350)
        assert page.locator(".grid-card", has_text="alpha.ts").is_visible()

        # 10b. Large folders: everything has a size, few rows are drawn, and the focus stays visible
        large = sandbox_root / "large"
        large.mkdir()
        for index in range(10_000):
            (large / f"file {index}.txt").write_bytes(b"x" * (index % 50))
        navigate_via_address_bar(page, str(large))
        for view, item, key in ((".details-view-stage", ".details-row[data-virtual-item]", "Control+2"),
                                (".grid-view-stage", ".grid-card", "Control+3")):
            page.keyboard.press(key)
            page.locator(view).wait_for(state="visible", timeout=5000)
            page.locator(item).first.wait_for(state="visible", timeout=5000)
            page.wait_for_timeout(200)
            drawn = page.locator(item).count()
            assert 10 < drawn < 300, f"{view} drew {drawn} of 10,000 items"
            page.keyboard.press("ArrowUp")
            last = page.locator(f"{item}.is-focused", has_text="file 9999.txt")
            last.wait_for(state="visible", timeout=3000)
            page.wait_for_timeout(150)
            stage_box = page.locator(view).bounding_box()
            last_box = last.bounding_box()
            assert stage_box and last_box
            assert last_box["y"] + last_box["height"] <= stage_box["y"] + stage_box["height"] + 1, (
                f"{view} does not scroll to the focused item"
            )
            maybe_shot(page, shots_dir, f"07b_large{view.split('-')[0]}_1280x820.png")
            page.keyboard.press("ArrowDown")
            page.locator(f"{item}.is-focused", has_text="file 0.txt").wait_for(state="visible", timeout=3000)
        navigate_via_address_bar(page, str(sandbox_root))

        # 11. Settings modal zero native titles
        page.keyboard.press("Control+,")
        page.locator(".settings-modal").wait_for(state="visible", timeout=3000)
        check_no_native_titles(page, "Settings IDE tab")
        page.locator(".settings-modal [role='tab']", has_text="Keybinds").click()
        page.wait_for_timeout(150)
        check_no_native_titles(page, "Settings Keybinds tab")
        page.locator(".settings-modal [role='tab']", has_text="Navigation & Feel").click()
        page.wait_for_timeout(150)
        check_no_native_titles(page, "Settings Feel tab")
        page.locator(".settings-modal [role='tab']", has_text="Windows").click()
        toggle = page.get_by_role("checkbox", name="Default file manager")
        toggle.wait_for(state="visible", timeout=3000)
        assert toggle.is_disabled() and not toggle.is_checked(), "The default file manager setting must be off here"
        check_no_native_titles(page, "Settings Windows tab")
        maybe_shot(page, shots_dir, "07b_settings_windows_1280x820.png")
        page.keyboard.press("Escape")
        page.wait_for_timeout(150)

        # 12. Compact viewport 960x660 check (Orbit with both panes open, breadcrumbs, HUD)
        page.set_viewport_size({"width": 960, "height": 660})
        navigate_via_address_bar(page, str(sandbox_root))
        page.keyboard.press("Control+1")
        page.locator(".orbit-bubble", has_text="script.ts").first.wait_for(state="attached", timeout=5000)
        page.wait_for_timeout(400)
        check_breadcrumb_no_overlap(page, "960x660 orbit")
        check_action_hud_single_line(page, "960x660 orbit")
        check_bubbles_hidden_above_parent(page, "960x660 orbit")
        maybe_shot(page, shots_dir, "08_compact_960x660_orbit.png")

        # Verify focused pill clear of neighbor orbs horizontally inside compact stage
        overlap_info = page.evaluate(
            """() => {
                const focused = document.querySelector('.orbit-bubble.is-focused .bubble-card-content');
                if (!focused) return null;
                const fr = focused.getBoundingClientRect();
                const neighbors = Array.from(document.querySelectorAll('.orbit-bubble:not(.is-focused) .bubble-node-orb'));
                const hits = [];
                for (const orb of neighbors) {
                    const r = orb.getBoundingClientRect();
                    const ox = Math.max(0, Math.min(fr.right, r.right) - Math.max(fr.left, r.left));
                    const oy = Math.max(0, Math.min(fr.bottom, r.bottom) - Math.max(fr.top, r.top));
                    if (ox > 4 && oy > 4) hits.push({ ox, oy });
                }
                return hits;
            }"""
        )
        assert not overlap_info, f"Focused pill overlaps neighbor orbs at 960x660: {overlap_info}"

        # Permanent delete cleanup check via UI
        page.keyboard.press("Control+3")
        page.wait_for_timeout(200)
        page.locator(".grid-card", has_text="readme.zip").click()
        page.keyboard.press("Shift+Delete")
        confirm = page.locator(".dialog-danger")
        confirm.wait_for(state="visible", timeout=3000)
        confirm.locator("button.dialog-danger-btn").click()
        page.wait_for_timeout(300)
        assert not (sandbox_root / "readme.zip").exists()

        # Recycle bin check via UI context menu label
        page.locator(".grid-card", has_text="verify-note.md").click(button="right")
        page.locator(".context-menu [role='menuitem']", has_text="Move to Recycle Bin").wait_for(
            state="visible", timeout=3000
        )
        page.locator(".context-menu [role='menuitem']", has_text="Move to Recycle Bin").click()
        page.wait_for_timeout(350)
        assert not (sandbox_root / "verify-note.md").exists()

        # 13. Recycle Bin view: restore brings the file back
        page.keyboard.press("Control+b")
        page.wait_for_timeout(150)
        if page.locator(".qa-item.is-trash").count() == 0:
            page.keyboard.press("Control+b")
        page.locator(".qa-item.is-trash").click()
        bin_dialog = page.locator(".recycle-dialog")
        row = bin_dialog.locator(".recycle-row", has_text="verify-note.md").first
        row.wait_for(state="visible", timeout=3000)
        maybe_shot(page, shots_dir, "13_recycle_bin.png")
        row.locator("input").check()
        bin_dialog.locator("button", has_text="Restore 1").click()
        row.wait_for(state="detached", timeout=3000)
        assert (sandbox_root / "verify-note.md").exists()
        page.keyboard.press("Escape")
        bin_dialog.wait_for(state="detached", timeout=3000)

        # 14. Extra columns, and a view that is remembered for one folder only
        page.set_viewport_size({"width": 1280, "height": 820})
        page.keyboard.press("Control+2")
        page.locator(".details-thead").click(button="right", position={"x": 200, "y": 12})
        page.locator(".context-menu [role^='menuitem']", has_text="Date Created").click()
        header = page.locator(".details-thead th", has_text="Date Created")
        header.wait_for(state="visible", timeout=3000)
        assert page.locator(".details-row td.details-col-extra").first.inner_text().strip() not in ("", "—")
        maybe_shot(page, shots_dir, "14_details_columns.png")
        page.evaluate(
            """async () => {
              const call = (name, args) => fetch('/__bubble_dev_api/' + name, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ args }),
              }).then((r) => r.json());
              const settings = await call('getSettings', []);
              await call('saveSettings', [{ ...settings, rememberFolderViews: true, defaultViewMode: 'orbit' }]);
            }"""
        )
        page.reload()
        page.locator(".orbit-bubble.is-focused").first.wait_for(state="visible", timeout=5000)
        navigate_via_address_bar(page, str(sandbox_root))
        page.keyboard.press("Control+2")
        page.locator(".details-table").wait_for(state="visible", timeout=3000)
        page.keyboard.press("Backspace")
        page.locator(".orbit-stage").wait_for(state="visible", timeout=3000)
        navigate_via_address_bar(page, str(sandbox_root))
        page.locator(".details-table").wait_for(state="visible", timeout=3000)

        # 15. What is typed the moment the address bar appears is kept, and the input has the focus at once
        kept = page.evaluate(
            """() => new Promise((resolve) => {
              const seen = new MutationObserver(() => {
                const input = document.querySelector('input.address-input');
                if (!input) return;
                seen.disconnect();
                const focused = document.activeElement === input;
                Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'typed early');
                input.dispatchEvent(new Event('input', { bubbles: true }));
                setTimeout(() => resolve({ value: input.value, focused }), 300);
              });
              seen.observe(document.body, { childList: true, subtree: true });
              document.querySelector('.breadcrumb-strip').click();
            })"""
        )
        assert kept == {"value": "typed early", "focused": True}, f"Early typing was lost: {kept}"
        page.keyboard.press("Escape")

        # 16. Refreshing while a slow folder opens doesn't cancel opening it
        page.evaluate(
            """() => {
              const original = window.fetch;
              window.fetch = async (url, init) => {
                const response = await original(url, init);
                if (String(url).endsWith('/listDirectory')) await new Promise((r) => setTimeout(r, 600));
                return response;
              };
            }"""
        )
        page.keyboard.press("Control+l")
        page.locator("input.address-input").fill(str(sandbox_root / "LargeFolder"))
        page.keyboard.press("Enter")
        page.locator("input.address-input").wait_for(state="detached", timeout=3000)
        page.wait_for_timeout(100)
        page.keyboard.press("F5")
        page.locator(".breadcrumb-strip button", has_text="LargeFolder").wait_for(state="visible", timeout=3000)

        browser.close()

    assert not page_errors, f"Uncaught page errors: {page_errors}"
    assert not console_errors, f"Console errors: {console_errors}"
    assert not failed_requests, f"Failed HTTP requests: {failed_requests}"


def main() -> int:
    parser = argparse.ArgumentParser(description="Verify BubbleExplorer UX journeys with Playwright.")
    parser.add_argument("--url", help="Optional running Vite dev server URL (e.g. http://127.0.0.1:5173).")
    parser.add_argument("--screenshots", help="Optional directory to save verification screenshots.")
    args = parser.parse_args()

    tmp_sandbox = Path(tempfile.mkdtemp(prefix="bubble-ux-verify-"))
    tmp_home = Path(tempfile.mkdtemp(prefix="bubble-ux-config-"))
    shots_dir = Path(args.screenshots) if args.screenshots else None
    if shots_dir:
        shots_dir.mkdir(parents=True, exist_ok=True)

    vite_proc: Optional[subprocess.Popen[str]] = None
    try:
        build_sandbox(tmp_sandbox)
        target_url = args.url
        if not target_url:
            port = find_free_port()
            target_url = f"http://127.0.0.1:{port}"
            env = os.environ.copy()
            env["XDG_CONFIG_HOME"] = str(tmp_home / "config")
            env["XDG_DATA_HOME"] = str(tmp_home / "data")
            vite_proc = subprocess.Popen(
                ["npx", "vite", "--host", "127.0.0.1", "--port", str(port), "--strictPort"],
                cwd=str(REPO_ROOT),
                env=env,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.PIPE,
                text=True,
                start_new_session=True,
            )
            wait_for_server(target_url)

        run_suite(target_url, tmp_sandbox, shots_dir)
        print("PASS: All BubbleExplorer UX verification checks succeeded with 0 errors.")
        return 0
    finally:
        if vite_proc is not None:
            try:
                pgid = os.getpgid(vite_proc.pid)
                os.killpg(pgid, signal.SIGTERM)
            except ProcessLookupError:
                pass
            try:
                vite_proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                try:
                    pgid = os.getpgid(vite_proc.pid)
                    os.killpg(pgid, signal.SIGKILL)
                except ProcessLookupError:
                    pass
                vite_proc.wait(timeout=2)
        shutil.rmtree(tmp_sandbox, ignore_errors=True)
        shutil.rmtree(tmp_home, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
