package com.nfsprogramming.telegramdrive

import android.content.Context
import android.net.Uri
import android.provider.OpenableColumns
import org.json.JSONObject
import java.io.File

/** Finds the real name and size behind a content:// URI. */
object FileResolver {
    /** Returns JSON {name, size}. */
    @JvmStatic
    fun getFileInfo(context: Context, uri: String): String {
        var name: String? = null
        var size = 0L
        try {
            val parsed = Uri.parse(uri)
            if (parsed.scheme == "content") {
                context.contentResolver.query(parsed, null, null, null, null)?.use { cursor ->
                    if (cursor.moveToFirst()) {
                        val nameColumn = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME)
                        val sizeColumn = cursor.getColumnIndex(OpenableColumns.SIZE)
                        if (nameColumn >= 0) name = cursor.getString(nameColumn)
                        if (sizeColumn >= 0) size = cursor.getLong(sizeColumn)
                    }
                }
            } else {
                val file = File(parsed.path ?: uri)
                name = file.name
                size = file.length()
            }
        } catch (e: Exception) {
            android.util.Log.w("FileResolver", "Could not read file details", e)
        }
        val safeName = name?.replace('/', '_')?.takeIf { it.isNotBlank() } ?: "file"
        return JSONObject().put("name", safeName).put("size", size).toString()
    }
}
