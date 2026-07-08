// Table Capture - Scheduler: alarm tick (SW keepalive during crawl) + cron preset re-runs.
(function () {
  'use strict';
  if (typeof globalThis.__tcScheduler !== 'undefined') return;

  const TICK_ALARM = 'tc-crawl-tick';
  const SCHED_ALARM_PREFIX = 'tc-crawl-sched:';
  const TICK_PERIOD_MIN = 0.5; // 30 seconds — under MV3 SW 5-minute idle kill

  async function ensureTickAlarm() {
    const existing = await chrome.alarms.get(TICK_ALARM);
    if (existing) return;
    chrome.alarms.create(TICK_ALARM, { periodInMinutes: TICK_PERIOD_MIN });
  }

  async function clearTickAlarm() {
    try { await chrome.alarms.clear(TICK_ALARM); } catch {}
  }

  async function setJobSchedule(jobId, intervalMinutes) {
    const name = SCHED_ALARM_PREFIX + jobId;
    await chrome.alarms.clear(name);
    if (!intervalMinutes) return;
    chrome.alarms.create(name, { periodInMinutes: intervalMinutes, delayInMinutes: intervalMinutes });
  }

  async function clearJobAlarm(jobId) {
    try { await chrome.alarms.clear(SCHED_ALARM_PREFIX + jobId); } catch {}
  }

  chrome.alarms.onAlarm.addListener(async (alarm) => {
    try {
      if (alarm.name === TICK_ALARM) {
        // Runner drains and finalizes as needed
        if (globalThis.__tcRunner) await globalThis.__tcRunner.drain();

        // If nothing to do, clear alarm
        if (globalThis.__tcPersist) {
          const jobs = await globalThis.__tcPersist.listJobs();
          const running = jobs.filter(j => j.status === 'running');
          if (running.length === 0) await clearTickAlarm();
        }
        return;
      }

      if (alarm.name.startsWith(SCHED_ALARM_PREFIX)) {
        const jobId = alarm.name.slice(SCHED_ALARM_PREFIX.length);
        const Rescanner = globalThis.__tcRescanner;
        if (!Rescanner) return;

        // CR-2: never rescan/reset a job that is still crawling — a mid-crawl
        // rescan would clobber in-flight progress. Defer to the next tick.
        if (globalThis.__tcPersist) {
          const job = await globalThis.__tcPersist.getJob(jobId);
          if (job && job.status === 'running') {
            console.warn('[tc-scheduler] skipping scheduled rescan; job still running', jobId);
            return;
          }
        }

        try {
          await Rescanner.rescanAndQueueNew(jobId);
        } catch (e) {
          console.error('[tc-scheduler] rescan failed', e);
        }
        // Start (or resume) the job
        const Job = globalThis.__tcJob;
        if (Job) await Job.startJob(jobId);
      }
    } catch (e) {
      console.error('[tc-scheduler] alarm handler error', e);
    }
  });

  globalThis.__tcScheduler = { ensureTickAlarm, clearTickAlarm, setJobSchedule, clearJobAlarm };
})();
