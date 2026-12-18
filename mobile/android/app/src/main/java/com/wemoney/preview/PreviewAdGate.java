package com.wemoney.preview;

// A new explicit action + successful current-session consent check are both required.
final class PreviewAdGate {
    private long revision;
    private boolean optedIn;
    private boolean consentReady;

    long begin() {
        long token = stop();
        optedIn = true;
        return token;
    }

    long stop() {
        optedIn = false;
        consentReady = false;
        return ++revision;
    }

    boolean isCurrent(long token) {
        return token == revision;
    }

    boolean consentResult(long token, boolean successful, boolean canRequestAds) {
        if (!isCurrent(token) || !optedIn) return false;
        if (!successful || !canRequestAds) {
            stop();
            return false;
        }
        consentReady = true;
        return true;
    }

    boolean canLoad(long token, boolean canRequestAds) {
        return isCurrent(token) && optedIn && consentReady && canRequestAds;
    }
}
