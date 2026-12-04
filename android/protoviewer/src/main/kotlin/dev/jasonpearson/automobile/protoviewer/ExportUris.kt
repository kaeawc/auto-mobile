package dev.jasonpearson.automobile.protoviewer

import android.content.Context
import android.net.Uri
import androidx.core.content.FileProvider
import java.io.File

/**
 * The content URI the share chooser reads an export from. A seam because FileProvider caches its
 * roots process-wide, so only one Robolectric test per JVM may resolve a real export URI.
 */
fun interface ExportUris {
  fun uriFor(context: Context, file: File): Uri
}

/** Grants the export through the app's `.exports` FileProvider. */
object FileProviderExportUris : ExportUris {
  override fun uriFor(context: Context, file: File): Uri =
    FileProvider.getUriForFile(context, "${context.packageName}.exports", file)
}
