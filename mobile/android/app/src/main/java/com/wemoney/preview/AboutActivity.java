package com.wemoney.preview;

import android.os.Bundle;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.appcompat.app.AppCompatActivity;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;

public final class AboutActivity extends AppCompatActivity {
    private AboutAds ads;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        ScrollView scroll = new ScrollView(this);
        LinearLayout panel = new LinearLayout(this);
        panel.setOrientation(LinearLayout.VERTICAL);
        scroll.addView(panel);
        setContentView(scroll);
        ViewCompat.setOnApplyWindowInsetsListener(scroll, (view, insets) -> {
            androidx.core.graphics.Insets edges = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
            scroll.setPadding(edges.left + dp(18), edges.top + dp(16),
                edges.right + dp(18), edges.bottom + dp(16));
            return insets;
        });
        ViewCompat.requestApplyInsets(scroll);
        TextView heading = new TextView(this);
        heading.setText("О приложении");
        heading.setTextSize(25);
        ViewCompat.setAccessibilityHeading(heading, true);
        panel.addView(heading);
        TextView info = new TextView(this);
        info.setText("«Мы» помогает вести личный и совместный учёт денег.");
        info.setTextSize(16);
        info.setPadding(0, dp(12), 0, dp(12));
        panel.addView(info);
        Button back = new Button(this);
        back.setText("Назад");
        back.setOnClickListener(v -> finish());
        panel.addView(back, new LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.WRAP_CONTENT, LinearLayout.LayoutParams.WRAP_CONTENT));
        ads = new AboutAds(this, panel);
    }

    @Override protected void onStop() {
        if (ads != null) ads.stop();
        super.onStop();
    }

    int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }
}
