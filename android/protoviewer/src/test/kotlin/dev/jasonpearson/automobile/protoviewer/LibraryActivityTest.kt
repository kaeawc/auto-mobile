package dev.jasonpearson.automobile.protoviewer

import android.app.ActivityManager
import android.content.Intent
import androidx.compose.ui.test.assertIsDisplayed
import androidx.compose.ui.test.assertIsOff
import androidx.compose.ui.test.assertIsOn
import androidx.compose.ui.test.junit4.v2.createComposeRule
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
import androidx.test.core.app.ApplicationProvider
import kotlinx.coroutines.test.UnconfinedTestDispatcher
import org.junit.After
import org.junit.Assert.*
import org.junit.Before
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.Robolectric
import org.robolectric.RobolectricTestRunner
import org.robolectric.Shadows.shadowOf
import org.robolectric.android.controller.ActivityController
import org.robolectric.shadows.ShadowAppTask

private const val DENIED_TEXT =
  "Local-network permission denied. Network access is off. Enable the switch to request permission again."

@RunWith(RobolectricTestRunner::class)
class LibraryActivityTest {
  @get:Rule val compose = createComposeRule()
  private val repository = FakeLibraryRepository()
  private val settings = FakeSettingsStore()
  private val blocklist = FakeContentBlocklist()
  private val terms = MemoryTermsAcceptance()
  private val permission = FakeLocalNetworkPermission()
  private val grant = FakeLocalNetworkGrant()
  private val exports = FakeExportFiles()
  private val sharer = CanonicalLibrarySharer(repository, exports, IdGenerator { SECOND })
  private var controller: ActivityController<LibraryActivity>? = null

  @Before
  fun configure() {
    ApplicationProvider.getApplicationContext<ProtoViewerApplication>().servicesFactory = {
      ProtoViewerServices(
        repository,
        LibraryStorage(FakePrototypeStorage()),
        UnconfinedTestDispatcher(),
        LibraryClock { 42 },
        settings = settings,
        localNetworkPermission = { _, result -> permission.apply { this.result = result } },
        localNetworkGrant = grant,
        sharer = sharer,
        blocklist = blocklist,
        terms = terms,
      )
    }
  }

  @After
  fun close() {
    controller?.pause()?.stop()?.destroy()
  }

  private fun launch(): LibraryActivity {
    controller = Robolectric.buildActivity(LibraryActivity::class.java).setup()
    compose.waitForIdle()
    return checkNotNull(controller).get()
  }

  @Test
  fun settingsRowsOpenTheLicensesScreenAndSecurityPolicy() {
    val activity = launch()
    compose.onNodeWithTag("open-licenses").performClick()
    val licenses = shadowOf(activity).nextStartedActivity
    assertEquals(LicensesActivity::class.java.name, licenses.component?.className)
    compose.onNodeWithTag("open-security-policy").performClick()
    val policy = shadowOf(activity).nextStartedActivity
    assertEquals(Intent.ACTION_VIEW, policy.action)
    assertEquals(SECURITY_POLICY_URL, policy.dataString)
  }

  @Test
  fun termsRowOpensThePublishedTermsOfUse() {
    val activity = launch()
    compose.onNodeWithTag("open-terms").performClick()
    val page = shadowOf(activity).nextStartedActivity
    assertEquals(Intent.ACTION_VIEW, page.action)
    assertEquals(TERMS_OF_USE_URL, page.dataString)
  }

  @Test
  fun firstShareWaitsForTermsAcceptanceThenSharesWithoutAskingAgain() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    val activity = launch()
    openMenu()
    compose.onNodeWithText("Share").performClick()
    compose.onNodeWithText("Accept the terms of use?").assertIsDisplayed()
    assertNull(shadowOf(activity).nextStartedActivity)
    assertTrue(exports.files.isEmpty())
    compose.onNodeWithTag("accept-terms").performClick()
    compose.waitForIdle()
    assertTrue(terms.accepted())
    compose.onNodeWithText("Accept the terms of use?").assertDoesNotExist()
    // Separate checks so a CI failure's line number shows where the share stopped.
    compose.onNodeWithText("Review sensitive prototype data").assertDoesNotExist()
    org.robolectric.shadows.ShadowLog.getLogsForTag("ProtoViewerShare").firstOrNull()?.let {
      throw IllegalStateException("share chooser failed", it.throwable)
    }
    compose.onNodeWithText(activity.getString(R.string.action_error)).assertDoesNotExist()
    assertTrue(exports.files.isNotEmpty())
    val chooser = shadowOf(activity).nextStartedActivity
    assertNotNull(chooser)
    assertEquals(Intent.ACTION_CHOOSER, chooser.action)
    shadowOf(activity).receiveResult(chooser, android.app.Activity.RESULT_OK, Intent())
    compose.waitForIdle()
    openMenu()
    compose.onNodeWithText("Share").performClick()
    compose.onNodeWithText("Accept the terms of use?").assertDoesNotExist()
    assertEquals(Intent.ACTION_CHOOSER, shadowOf(activity).nextStartedActivity?.action)
  }

  @Test
  fun readingTheTermsOpensThePublishedPageAndKeepsAsking() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    val activity = launch()
    openMenu()
    compose.onNodeWithText("Share").performClick()
    compose.onNodeWithTag("read-terms").performClick()
    val page = shadowOf(activity).nextStartedActivity
    assertEquals(Intent.ACTION_VIEW, page.action)
    assertEquals(TERMS_OF_USE_URL, page.dataString)
    assertFalse(terms.accepted())
    assertTrue(exports.files.isEmpty())
    compose.onNodeWithText("Accept the terms of use?").assertIsDisplayed()
  }

  @Test
  fun cancellingTheTermsSharesNothingAndAsksAgainNextTime() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    val activity = launch()
    openMenu()
    compose.onNodeWithText("Share").performClick()
    compose.onNodeWithText("Cancel").performClick()
    compose.onNodeWithText("Accept the terms of use?").assertDoesNotExist()
    assertFalse(terms.accepted())
    assertNull(shadowOf(activity).nextStartedActivity)
    assertTrue(exports.files.isEmpty())
    openMenu()
    compose.onNodeWithText("Share").performClick()
    compose.onNodeWithText("Accept the terms of use?").assertIsDisplayed()
  }

  @Test
  fun contactRowPublishesTheReportAddressAndOpensMail() {
    val activity = launch()
    compose.onNodeWithText(REPORT_CONTACT_EMAIL).assertIsDisplayed()
    compose.onNodeWithTag("open-contact").performClick()
    val mail = shadowOf(activity).nextStartedActivity
    assertEquals(Intent.ACTION_SENDTO, mail.action)
    assertEquals(REPORT_CONTACT_EMAIL, mail.getStringArrayExtra(Intent.EXTRA_EMAIL)?.single())
  }

  @Test
  fun reportOnAReceivedPrototypeMailsItsDetails() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    val activity = launch()
    openMenu()
    compose.onNodeWithTag("report-$FIRST").performClick()
    val mail = shadowOf(activity).nextStartedActivity
    assertEquals(Intent.ACTION_SENDTO, mail.action)
    assertTrue(
      checkNotNull(mail.getStringExtra(Intent.EXTRA_TEXT)).contains(Fixtures.entry().specSha256),
    )
  }

  @Test
  fun hideRequiresConfirmationThenRemovesTheRow() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    val activity = launch()
    val task = existingTask(activity, FIRST)
    openMenu()
    compose.onNodeWithTag("hide-$FIRST").performClick()
    compose.onNodeWithText("Hide this prototype?").assertIsDisplayed()
    compose.onNodeWithTag("confirm-hide").performClick()
    assertEquals(setOf(Fixtures.entry().specSha256), blocklist.hidden)
    compose.onNodeWithTag("library-$FIRST").assertDoesNotExist()
    assertTrue(shadowOf(task).isFinishedAndRemoved)
  }

  @Test
  fun blockIsOfferedOnlyWithALinkHostAndHidesThatHost() {
    val linked = Fixtures.prototype(SECOND)
    repository.prototypes[SECOND] =
      linked.copy(
        entry = linked.entry.copy(source = LibrarySource.share, sourceHost = "proto.example.com"),
      )
    repository.prototypes[FIRST] = Fixtures.prototype()
    launch()
    compose
      .onNodeWithContentDescription("More options for ${Fixtures.entry(SECOND).label}")
      .performClick()
    compose.onNodeWithTag("block-$SECOND").performClick()
    compose.onNodeWithText("Block proto.example.com?").assertIsDisplayed()
    compose.onNodeWithTag("confirm-block").performClick()
    assertEquals(setOf("proto.example.com"), blocklist.hosts)
    compose.onNodeWithTag("library-$SECOND").assertDoesNotExist()
    openMenu()
    compose.onNodeWithTag("report-$FIRST").assertIsDisplayed()
    compose.onNodeWithTag("block-$FIRST").assertDoesNotExist()
  }

  @Test
  fun ownPrototypesOfferNoReportOrHide() {
    val own = Fixtures.prototype()
    repository.prototypes[FIRST] = own.copy(entry = own.entry.copy(source = LibrarySource.mcp))
    launch()
    openMenu()
    compose.onNodeWithTag("report-$FIRST").assertDoesNotExist()
    compose.onNodeWithTag("hide-$FIRST").assertDoesNotExist()
  }

  private fun openMenu() {
    compose
      .onNodeWithContentDescription("More options for ${Fixtures.entry().label}")
      .performClick()
  }

  @Test
  fun emptyLibraryShowsEmptyState() {
    launch()
    compose.onNodeWithText("Your prototype library is empty.").assertIsDisplayed()
  }

  @Test
  fun switchStartsOffAndUpdatesSharedSettingWithoutPromptOnLowerApi() {
    launch()
    compose.onNodeWithTag("allow-network").assertIsOff().performClick().assertIsOn()
    assertTrue(settings.allowNetwork.value)
    assertEquals(0, permission.requests)
    compose.onNodeWithTag("allow-network").performClick().assertIsOff()
    assertFalse(settings.allowNetwork.value)
  }

  @Test
  fun denialTurnsSwitchOffAndExplainsNetworkIsDisabled() {
    launch()
    compose.onNodeWithTag("allow-network").performClick()
    // Deliver the injected platform result without requiring a Robolectric API 37 sandbox.
    compose.runOnIdle { permission.result(false) }
    compose
      .onNodeWithText(
        "Local-network permission denied. Network access is off. Enable the switch to request permission again.",
      )
      .assertIsDisplayed()
    compose.onNodeWithTag("allow-network").assertIsOff()
    assertFalse(settings.allowNetwork.value)
    compose.onNodeWithTag("allow-network").performClick()
    compose
      .onNodeWithText(
        "Local-network permission denied. Network access is off. Enable the switch to request permission again.",
      )
      .assertDoesNotExist()
  }

  @Test
  fun revokedPermissionAtStartTurnsSwitchOffAndExplainsDenial() {
    settings.setAllowNetwork(true)
    grant.granted = false
    launch()
    compose.onNodeWithTag("allow-network").assertIsOff()
    assertFalse(settings.allowNetwork.value)
    compose.onNodeWithText(DENIED_TEXT).assertIsDisplayed()
  }

  @Test
  fun revokedPermissionDetectedOnResumeTurnsSwitchOff() {
    settings.setAllowNetwork(true)
    launch()
    compose.onNodeWithTag("allow-network").assertIsOn()
    grant.granted = false
    compose.runOnIdle { controller?.pause()?.resume() }
    compose.onNodeWithTag("allow-network").assertIsOff()
    assertFalse(settings.allowNetwork.value)
    compose.onNodeWithText(DENIED_TEXT).assertIsDisplayed()
  }

  @Test
  fun revokedPermissionDetectedOnWindowFocusTurnsSwitchOffWithoutResume() {
    settings.setAllowNetwork(true)
    val activity = launch()
    compose.onNodeWithTag("allow-network").assertIsOn()
    grant.granted = false
    // A revoke in a floating settings window or split screen never pauses this activity.
    compose.runOnIdle { activity.onWindowFocusChanged(true) }
    compose.onNodeWithTag("allow-network").assertIsOff()
    assertFalse(settings.allowNetwork.value)
    compose.onNodeWithText(DENIED_TEXT).assertIsDisplayed()
  }

  @Test
  fun losingWindowFocusDoesNotQueryTheGrant() {
    settings.setAllowNetwork(true)
    val activity = launch()
    val before = grant.checks
    compose.runOnIdle { activity.onWindowFocusChanged(false) }
    assertEquals(before, grant.checks)
    assertTrue(settings.allowNetwork.value)
  }

  @Test
  fun grantedPermissionKeepsSwitchOn() {
    settings.setAllowNetwork(true)
    launch()
    compose.onNodeWithTag("allow-network").assertIsOn()
    assertTrue(settings.allowNetwork.value)
    compose.onNodeWithText(DENIED_TEXT).assertDoesNotExist()
  }

  @Test
  fun rowsOpenDocumentIntentWithLibraryId() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    repository.prototypes[SECOND] = Fixtures.prototype(SECOND)
    val activity = launch()
    compose.onNodeWithTag("library-$FIRST").assertIsDisplayed().performClick()
    compose.onNodeWithTag("library-$SECOND").assertIsDisplayed()
    val intent = shadowOf(activity).nextStartedActivity
    assertEquals(ViewerActivity::class.java.name, intent.component?.className)
    assertEquals(FIRST, intent.getStringExtra(ViewerLaunch.LIBRARY_ID))
    assertTrue(intent.flags and Intent.FLAG_ACTIVITY_NEW_DOCUMENT != 0)
    assertTrue(intent.data.toString().contains(FIRST))
  }

  @Test
  fun resetRequiresConfirmationAndCancellationDoesNothing() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    launch()
    compose
      .onNodeWithContentDescription("More options for ${Fixtures.entry().label}")
      .performClick()
    compose.onNodeWithText("Reset").performClick()
    compose.onNodeWithText("Reset prototype?").assertIsDisplayed()
    compose.onNodeWithText("Cancel").performClick()
    assertTrue(repository.resets.isEmpty())
  }

  @Test
  fun repositoryFailureShowsAnError() {
    repository.error = LibraryError.Storage
    launch()
    compose.onNodeWithText("Unable to read the prototype library.").assertIsDisplayed()
  }

  @Test
  fun tapFocusesExistingDocumentWithoutRestarting() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    val activity = launch()
    val task = existingTask(activity, FIRST)
    compose.onNodeWithTag("library-$FIRST").performClick()
    assertTrue(shadowOf(task).hasMovedToFront())
    assertFalse(shadowOf(task).isFinishedAndRemoved)
    assertNull(shadowOf(activity).nextStartedActivity)
  }

  @Test
  fun relaunchReplacesRestoredDocument() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    val activity = launch()
    val task = existingTask(activity, FIRST)
    compose
      .onNodeWithContentDescription("More options for ${Fixtures.entry().label}")
      .performClick()
    compose.onNodeWithText("Relaunch").performClick()
    assertTrue(shadowOf(task).isFinishedAndRemoved)
    assertEquals(
      FIRST,
      shadowOf(activity).nextStartedActivity.getStringExtra(ViewerLaunch.LIBRARY_ID),
    )
  }

  @Test
  fun confirmedResetClearsStorageAndOpensDocument() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    val activity = launch()
    compose
      .onNodeWithContentDescription("More options for ${Fixtures.entry().label}")
      .performClick()
    compose.onNodeWithText("Reset").performClick()
    compose.onNodeWithTag("confirm-reset").performClick()
    compose.waitForIdle()
    assertEquals(listOf(FIRST), repository.resets)
    assertEquals(
      FIRST,
      shadowOf(activity).nextStartedActivity.getStringExtra(ViewerLaunch.LIBRARY_ID),
    )
  }

  @Test
  fun deleteRequiresConfirmationAndRemovesEntry() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    val activity = launch()
    val task = existingTask(activity, FIRST)
    compose
      .onNodeWithContentDescription("More options for ${Fixtures.entry().label}")
      .performClick()
    compose.onNodeWithText("Delete").performClick()
    compose.onNodeWithText("Delete prototype?").assertIsDisplayed()
    assertTrue(repository.prototypes.containsKey(FIRST))
    compose.onNodeWithTag("confirm-delete").performClick()
    compose.waitForIdle()
    assertFalse(repository.prototypes.containsKey(FIRST))
    assertTrue(shadowOf(task).isFinishedAndRemoved)
  }

  @Test
  fun shareGrantsOnlyReadAccessToScopedCanonicalExportAndCleansOnReturn() {
    repository.prototypes[FIRST] = Fixtures.prototype()
    terms.accept()
    val activity = launch()
    compose
      .onNodeWithContentDescription("More options for ${Fixtures.entry().label}")
      .performClick()
    compose.onNodeWithText("Share").performClick()
    val chooser = shadowOf(activity).nextStartedActivity
    assertEquals(Intent.ACTION_CHOOSER, chooser.action)
    val send =
      androidx.core.content.IntentCompat.getParcelableExtra(
        chooser,
        Intent.EXTRA_INTENT,
        Intent::class.java,
      )!!
    assertEquals(Intent.ACTION_SEND, send.action)
    assertEquals(PROTOTYPE_BUNDLE_MIME, send.type)
    assertEquals(Intent.FLAG_GRANT_READ_URI_PERMISSION, send.flags)
    val uri =
      androidx.core.content.IntentCompat.getParcelableExtra(
        send,
        Intent.EXTRA_STREAM,
        android.net.Uri::class.java,
      )!!
    assertEquals("${activity.packageName}.exports", uri.authority)
    assertTrue(uri.path!!.startsWith("/prototype_exports/"))
    assertEquals(uri, send.clipData!!.getItemAt(0).uri)
    assertTrue(exports.files.isNotEmpty())
    shadowOf(activity).receiveResult(chooser, android.app.Activity.RESULT_OK, Intent())
    compose.waitForIdle()
    // Cleanup outlives the Activity and executes on the injected immediate I/O dispatcher.
    assertTrue(exports.files.isEmpty())
  }

  private fun existingTask(activity: LibraryActivity, id: String): ActivityManager.AppTask {
    val task = ShadowAppTask.newInstance()
    shadowOf(task)
      .setTaskInfo(
        ActivityManager.RecentTaskInfo().apply { baseIntent = ViewerLaunch.intent(activity, id) },
      )
    shadowOf(activity.getSystemService(ActivityManager::class.java)).setAppTasks(listOf(task))
    return task
  }
}
