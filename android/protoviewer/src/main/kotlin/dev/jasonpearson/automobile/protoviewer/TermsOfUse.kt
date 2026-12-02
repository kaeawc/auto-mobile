package dev.jasonpearson.automobile.protoviewer

import android.content.ActivityNotFoundException
import android.content.Context
import android.content.Intent
import android.content.SharedPreferences
import android.util.Log
import androidx.core.content.edit
import androidx.core.net.toUri

/** The published terms of use; the docs site builds it from `docs/protoviewer/terms.md`. */
internal const val TERMS_OF_USE_URL = "https://kaeawc.github.io/auto-mobile/protoviewer/terms/"

/**
 * Version of the terms a user accepts; raise it when the published terms change materially so every
 * user accepts the new text before their next share (#19269).
 */
internal const val TERMS_VERSION = 1

/** One-time acceptance of the terms of use before the user's first share (#19269). */
interface TermsAcceptance {
  /** True once the user accepted [TERMS_VERSION] or later. */
  fun accepted(): Boolean

  fun accept()
}

class SharedPreferencesTermsAcceptance(
  private val preferences: SharedPreferences,
  private val version: Int = TERMS_VERSION,
) : TermsAcceptance {
  override fun accepted(): Boolean = preferences.getInt(ACCEPTED_VERSION, 0) >= version

  override fun accept() {
    preferences.edit { putInt(ACCEPTED_VERSION, version) }
  }

  private companion object {
    const val ACCEPTED_VERSION = "accepted_terms_version"
  }
}

/** Not persisted: the default for services built without storage, so nothing is pre-accepted. */
class MemoryTermsAcceptance : TermsAcceptance {
  @Volatile private var accepted = false

  override fun accepted(): Boolean = accepted

  override fun accept() {
    accepted = true
  }
}

/** Opens the published terms of use in the user's browser; false when nothing can show them. */
internal fun launchTermsOfUse(context: Context): Boolean =
  try {
    context.startActivity(Intent(Intent.ACTION_VIEW, TERMS_OF_USE_URL.toUri()))
    true
  } catch (error: ActivityNotFoundException) {
    Log.w("ProtoViewerTerms", "No app can open the terms of use", error)
    false
  }
