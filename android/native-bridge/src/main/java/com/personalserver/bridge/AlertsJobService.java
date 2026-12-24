package com.personalserver.bridge;

import android.app.job.JobParameters;
import android.app.job.JobService;

import java.util.concurrent.Executors;

/**
 * Independent JobScheduler service for 15-minute remote alert checks.
 * Survives reboot when scheduled with setPersisted(true); requires NO BridgeService.
 */
public class AlertsJobService extends JobService {
    @Override
    public boolean onStartJob(final JobParameters params) {
        Executors.newSingleThreadExecutor().execute(() -> {
            try {
                new AlertsNotifier(getApplicationContext()).pollOnce();
            } finally {
                jobFinished(params, false);
            }
        });
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return false;
    }
}
