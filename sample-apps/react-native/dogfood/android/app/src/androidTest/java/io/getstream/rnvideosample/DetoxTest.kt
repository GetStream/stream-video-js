package io.getstream.rnvideosample

import androidx.test.ext.junit.runners.AndroidJUnit4
import androidx.test.filters.LargeTest
import com.wix.detox.Detox
import com.wix.detox.config.DetoxConfig
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith

/** Entry point of the Detox e2e suite (e2e/README.md). */
@RunWith(AndroidJUnit4::class)
@LargeTest
class DetoxTest {
    // Detox 20 accepts only ActivityTestRule and launches the activity itself.
    @Suppress("DEPRECATION")
    @get:Rule
    val activityRule = androidx.test.rule.ActivityTestRule(MainActivity::class.java, false, false)

    @Test
    fun runDetoxTests() {
        val detoxConfig = DetoxConfig().apply {
            idlePolicyConfig.masterTimeoutSec = 90
            idlePolicyConfig.idleResourceTimeoutSec = 60
            rnContextLoadTimeoutSec = if (BuildConfig.DEBUG) 180 else 60
        }
        Detox.runTests(activityRule, detoxConfig)
    }
}
