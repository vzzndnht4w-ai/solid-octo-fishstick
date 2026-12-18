package com.wemoney.preview;

import static org.junit.Assert.*;
import org.junit.Test;

public final class PreviewAdGateTest {
    @Test public void buttonAndCurrentConsentAreBothRequired() {
        PreviewAdGate gate = new PreviewAdGate();
        assertFalse(gate.canLoad(0, true));
        long token = gate.begin();
        assertFalse(gate.canLoad(token, true));
        assertTrue(gate.consentResult(token, true, true));
        assertTrue(gate.canLoad(token, true));
        assertFalse(gate.canLoad(token, false));
    }

    @Test public void errorsAndRefusalsCannotReusePreviousConsent() {
        PreviewAdGate gate = new PreviewAdGate();
        long token = gate.begin();
        assertFalse(gate.consentResult(token, false, true));
        assertFalse(gate.canLoad(token, true));
        token = gate.begin();
        assertFalse(gate.consentResult(token, true, false));
        assertFalse(gate.canLoad(token, true));
    }

    @Test public void leavingOrRevokingMakesAllOldCallbacksHarmless() {
        PreviewAdGate gate = new PreviewAdGate();
        long token = gate.begin();
        gate.stop();
        assertFalse(gate.consentResult(token, true, true));
        long next = gate.begin();
        assertFalse(gate.canLoad(token, true));
        assertFalse(gate.canLoad(next, true));
    }
}
