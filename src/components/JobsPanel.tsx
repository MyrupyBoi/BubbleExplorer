import React, { useEffect, useState } from 'react';
import { AlertTriangle, Pause, Play, Shield, X } from 'lucide-react';
import type { JobAction, JobStatus } from '../../shared/types';
import { bubbleApi } from '../utils/bubbleApi';
import { formatBytes } from '../utils/sortAndFilter';
import { tooltipProps } from './Tooltip';

/** Most operations end sooner than this, and a flashing panel would only distract. */
const SHOW_AFTER_MS = 600;

export function formatTimeLeft(seconds: number): string {
  if (seconds < 60) return `${Math.max(1, Math.round(seconds))} s left`;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min left`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min left`;
}

/** The line under a job's progress bar. */
export function describeJob(job: JobStatus): string {
  if (job.state === 'queued') return 'Waiting for other operations to finish';
  const parts: string[] = [];
  if (job.bytesTotal) parts.push(`${formatBytes(job.bytesDone)} of ${formatBytes(job.bytesTotal)}`);
  else if (job.bytesDone > 0) parts.push(formatBytes(job.bytesDone));
  if (job.itemsTotal && job.itemsTotal > 1) {
    parts.push(`${Math.min(job.itemsDone, job.itemsTotal)} of ${job.itemsTotal} items`);
  }
  if (job.state === 'paused') parts.push('Paused');
  else if (job.bytesPerSecond > 0) parts.push(`${formatBytes(job.bytesPerSecond)}/s`);
  if (job.state === 'running' && job.secondsLeft) parts.push(formatTimeLeft(job.secondsLeft));
  return parts.join(' · ') || 'Working…';
}

const JobCard: React.FC<{ job: JobStatus }> = ({ job }) => {
  const act = (action: JobAction) => (): void => void bubbleApi.controlJob(job.id, action);
  const { problem } = job;
  const fraction = job.bytesTotal ? Math.min(1, job.bytesDone / job.bytesTotal) : undefined;
  const isPaused = job.state === 'paused';
  const canPause = job.kind !== 'trash';
  return (
    <section
      className={`job-card ${problem ? 'has-problem' : ''}`}
      role={problem ? 'alertdialog' : 'status'}
      aria-label={job.label}
    >
      <header className="job-card-header">
        <span className="job-card-title">{job.label}</span>
        {canPause && !problem && (
          <button
            type="button"
            className="icon-btn"
            onClick={act(isPaused ? 'resume' : 'pause')}
            {...tooltipProps(isPaused ? 'Resume' : 'Pause')}
          >
            {isPaused ? <Play size={13} /> : <Pause size={13} />}
          </button>
        )}
        <button
          type="button"
          className="icon-btn"
          onClick={act('cancel')}
          {...tooltipProps('Cancel', undefined, 'Finished files stay, and the rest is left alone')}
        >
          <X size={14} />
        </button>
      </header>
      {problem ? (
        <>
          <p className="job-card-problem">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>
              <strong data-tooltip={problem.path}>{problem.path.split(/[\\/]/).pop()}</strong>{' '}
              {problem.message}
            </span>
          </p>
          <div className="job-card-actions">
            <button type="button" className="ghost-btn" onClick={act('skip')}>
              Skip
            </button>
            <button type="button" className="ghost-btn" onClick={act('skipAll')}>
              Skip All
            </button>
            <button type="button" className="primary-btn" onClick={act('retry')}>
              Retry
            </button>
            {problem.canElevate && (
              <button
                type="button"
                className="primary-btn"
                onClick={act('elevate')}
                {...tooltipProps('Continue as administrator', undefined, 'Windows asks for permission')}
              >
                <Shield size={13} />
                <span>Continue</span>
              </button>
            )}
          </div>
        </>
      ) : (
        <>
          <div
            className={`job-bar ${fraction === undefined ? 'is-indeterminate' : ''} ${isPaused ? 'is-paused' : ''}`}
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={fraction === undefined ? undefined : Math.round(fraction * 100)}
          >
            <span style={fraction === undefined ? undefined : { width: `${fraction * 100}%` }} />
          </div>
          <p className="job-card-detail">{describeJob(job)}</p>
        </>
      )}
    </section>
  );
};

export const JobsPanel: React.FC = () => {
  const [jobs, setJobs] = useState<JobStatus[]>([]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(
    () =>
      bubbleApi.onJobsChanged((next) => {
        setJobs(next);
        setNow(Date.now());
      }),
    []
  );
  const isOld = (job: JobStatus): boolean => now - job.startedAt > SHOW_AFTER_MS;
  const hasYoung = jobs.some((job) => !job.problem && !isOld(job));
  // A paused job sends no more updates, so its card needs a timer to appear.
  useEffect(() => {
    if (!hasYoung) return;
    const timer = setTimeout(() => setNow(Date.now()), SHOW_AFTER_MS + 50);
    return () => clearTimeout(timer);
  }, [hasYoung, now]);
  const visible = jobs.filter((job) => job.problem || isOld(job));
  if (visible.length === 0) return null;
  return (
    <div className="jobs-panel" aria-label="Running operations">
      {visible.map((job) => (
        <JobCard key={job.id} job={job} />
      ))}
    </div>
  );
};
