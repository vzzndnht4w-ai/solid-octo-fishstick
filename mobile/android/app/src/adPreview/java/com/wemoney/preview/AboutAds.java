package com.wemoney.preview;

import android.os.Bundle;
import android.view.View;
import android.widget.Button;
import android.widget.FrameLayout;
import android.widget.LinearLayout;
import android.widget.TextView;
import com.google.ads.mediation.admob.AdMobAdapter;
import com.google.android.gms.ads.AdListener;
import com.google.android.gms.ads.AdRequest;
import com.google.android.gms.ads.AdSize;
import com.google.android.gms.ads.AdView;
import com.google.android.gms.ads.LoadAdError;
import com.google.android.gms.ads.MobileAds;
import com.google.android.gms.ads.RequestConfiguration;
import com.google.android.ump.ConsentInformation;
import com.google.android.ump.ConsentRequestParameters;
import com.google.android.ump.UserMessagingPlatform;

final class AboutAds {
    // Official Android anchored adaptive test unit; no project or advertiser IDs.
    private static final String TEST_BANNER = "ca-app-pub-3940256099942544/9214589741";
    private final AboutActivity screen;
    private final LinearLayout panel;
    private final PreviewAdGate gate = new PreviewAdGate();
    private final ConsentInformation consent;
    private final Button show;
    private final Button hide;
    private final Button privacy;
    private final TextView message;
    private final FrameLayout slot;
    private AdView banner;

    AboutAds(AboutActivity screen, LinearLayout panel) {
        this.screen = screen;
        this.panel = panel;
        consent = UserMessagingPlatform.getConsentInformation(screen.getApplicationContext());

        TextView explanation = new TextView(screen);
        explanation.setText("Тестовая реклама выключена. Если включить предпросмотр, " +
            "Google проверит настройки конфиденциальности. Приложение не передаёт записи, " +
            "суммы, почту или ID аккаунта.");
        explanation.setPadding(0, screen.dp(16), 0, screen.dp(8));
        panel.addView(explanation);
        show = button("Показать тестовый баннер", this::requestBanner);
        hide = button("Убрать баннер", this::stop);
        hide.setVisibility(View.GONE);
        privacy = button("Настройки конфиденциальности рекламы", this::openPrivacy);
        message = new TextView(screen);
        message.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        panel.addView(message);
        slot = new FrameLayout(screen);
        slot.setVisibility(View.GONE);
        panel.addView(slot);
        updatePrivacy();
    }

    private Button button(String text, Runnable act) {
        Button button = new Button(screen);
        button.setText(text);
        button.setOnClickListener(v -> act.run());
        panel.addView(button);
        return button;
    }

    private boolean current(long token) {
        return gate.isCurrent(token) && !screen.isFinishing() && !screen.isDestroyed();
    }

    private void updatePrivacy() {
        // Unknown is reachable too: this allows checking without opting into ads.
        privacy.setVisibility(consent.getPrivacyOptionsRequirementStatus()
            == ConsentInformation.PrivacyOptionsRequirementStatus.NOT_REQUIRED
            ? View.GONE : View.VISIBLE);
    }

    private void requestBanner() {
        long token = gate.begin();
        show.setEnabled(false);
        hide.setVisibility(View.VISIBLE);
        message.setText("Проверяем настройки конфиденциальности…");
        consent.requestConsentInfoUpdate(screen, new ConsentRequestParameters.Builder().build(), () -> {
            if (!current(token)) return;
            updatePrivacy();
            UserMessagingPlatform.loadAndShowConsentFormIfRequired(screen, error -> {
                if (!current(token)) return;
                updatePrivacy();
                if (!gate.consentResult(token, error == null, consent.canRequestAds())) {
                    unavailable();
                    return;
                }
                initialize(token);
            });
        }, error -> {
            // An error must not fall back to cached eligibility from a previous visit.
            if (current(token)) unavailable();
        });
    }

    private void openPrivacy() {
        stop();
        long token = gate.stop();
        message.setText("Проверяем настройки конфиденциальности…");
        privacy.setEnabled(false);
        consent.requestConsentInfoUpdate(screen, new ConsentRequestParameters.Builder().build(), () -> {
            if (!current(token)) return;
            updatePrivacy();
            if (consent.getPrivacyOptionsRequirementStatus()
                != ConsentInformation.PrivacyOptionsRequirementStatus.REQUIRED) {
                privacy.setEnabled(true);
                message.setText("Дополнительная форма сейчас не требуется.");
                return;
            }
            UserMessagingPlatform.showPrivacyOptionsForm(screen, error -> {
                if (!current(token)) return;
                privacy.setEnabled(true);
                updatePrivacy();
                if (error == null) message.setText("Баннер выключен. Его можно включить вручную.");
                else unavailable();
            });
        }, error -> {
            if (current(token)) unavailable();
        });
    }

    private void initialize(long token) {
        if (!current(token) || !gate.canLoad(token, consent.canRequestAds())) return;
        // The only SDK is Google; do not allow automatic mediation adapters.
        MobileAds.disableMediationAdapterInitialization(screen.getApplicationContext());
        MobileAds.setRequestConfiguration(new RequestConfiguration.Builder()
            .setPublisherPrivacyPersonalizationState(RequestConfiguration.PublisherPrivacyPersonalizationState.DISABLED)
            .build());
        MobileAds.initialize(screen.getApplicationContext(), result ->
            screen.runOnUiThread(() -> {
                if (!current(token) || !gate.canLoad(token, consent.canRequestAds())) return;
                // Google requires initialization before persisting this decision.
                if (!MobileAds.putPublisherFirstPartyIdEnabled(false)) { unavailable(); return; }
                load(token);
            }));
    }

    private void load(long token) {
        int width = (int) (panel.getWidth() / screen.getResources().getDisplayMetrics().density);
        if (width < 200) { unavailable(); return; }
        AdView view = new AdView(screen);
        banner = view;
        view.setAdSize(AdSize.getCurrentOrientationAnchoredAdaptiveBannerAdSize(screen, width));
        view.setAdUnitId(TEST_BANNER);
        slot.addView(view);
        view.setAdListener(new AdListener() {
            @Override public void onAdLoaded() {
                if (!current(token)) return;
                if (!gate.canLoad(token, consent.canRequestAds())) { unavailable(); return; }
                message.setText("Тестовый баннер");
                slot.setVisibility(View.VISIBLE);
            }

            @Override public void onAdFailedToLoad(LoadAdError error) {
                if (current(token)) unavailable();
            }
        });
        Bundle noPersonalization = new Bundle();
        noPersonalization.putString("npa", "1");
        // No targeting, app account ID, custom parameters or journal data.
        view.loadAd(new AdRequest.Builder()
            .addNetworkExtrasBundle(AdMobAdapter.class, noPersonalization)
            .build());
    }

    private void unavailable() {
        stop();
        message.setText("Тестовый баннер недоступен. Реклама не показывается.");
    }

    void stop() {
        gate.stop();
        slot.setVisibility(View.GONE);
        if (banner != null) {
            slot.removeView(banner);
            banner.destroy();
            banner = null;
        }
        hide.setVisibility(View.GONE);
        show.setEnabled(true);
        privacy.setEnabled(true);
        updatePrivacy();
        message.setText("");
    }
}
