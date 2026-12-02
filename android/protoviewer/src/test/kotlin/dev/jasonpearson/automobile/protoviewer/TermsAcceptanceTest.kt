package dev.jasonpearson.automobile.protoviewer

import android.content.Context
import androidx.test.core.app.ApplicationProvider
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner

@RunWith(RobolectricTestRunner::class)
class TermsAcceptanceTest {
  private val preferences =
    ApplicationProvider.getApplicationContext<Context>()
      .getSharedPreferences("terms-acceptance-test", Context.MODE_PRIVATE)
      .also { it.edit().clear().commit() }

  @Test
  fun startsUnacceptedAndPersistsAcceptance() {
    assertFalse(SharedPreferencesTermsAcceptance(preferences).accepted())
    SharedPreferencesTermsAcceptance(preferences).accept()
    assertTrue(SharedPreferencesTermsAcceptance(preferences).accepted())
  }

  @Test
  fun newerTermsVersionAsksAgain() {
    SharedPreferencesTermsAcceptance(preferences, version = 1).accept()
    val newer = SharedPreferencesTermsAcceptance(preferences, version = 2)
    assertFalse(newer.accepted())
    newer.accept()
    assertTrue(SharedPreferencesTermsAcceptance(preferences, version = 1).accepted())
  }

  @Test
  fun termsUrlIsTheDocsSitePage() {
    assertEquals("https://kaeawc.github.io/auto-mobile/protoviewer/terms/", TERMS_OF_USE_URL)
  }
}
