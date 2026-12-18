package com.wemoney.preview;

import static org.junit.Assert.*;
import org.junit.Test;

public final class EmailReturnTest {
    private static final String APP = "com.wemoney.preview";
    private static final String ROUTE = APP + ".auth://auth/email-confirmed";

    @Test public void onlyExactTokenFreeCallbackMatches() {
        assertTrue(EmailReturn.matches(APP, ROUTE));
        for (String invalid : new String[] {
            null, ROUTE + "/", ROUTE + "?", ROUTE + "#", ROUTE + "?code=synthetic",
            ROUTE + "#access_token=synthetic", APP + ".auth://alias@auth/email-confirmed",
            APP + ".auth://auth:443/email-confirmed", APP + ".auth://auth/%65mail-confirmed",
            "https://auth/email-confirmed", APP + ".auth://another/email-confirmed",
        }) assertFalse(EmailReturn.matches(APP, invalid));
        assertFalse(EmailReturn.matches(APP + ".adsdemo", ROUTE));
        assertTrue(EmailReturn.matches(APP + ".adsdemo", APP + ".adsdemo.auth://auth/email-confirmed"));
    }
}
