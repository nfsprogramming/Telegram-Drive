package com.nfsprogramming.telegramdrive

import android.content.Context
import android.net.Uri
import android.provider.DocumentsContract
import android.provider.DocumentsContract.Document
import org.json.JSONArray
import org.json.JSONObject

/** Lists every file below a folder picked with the system folder picker. */
object FolderScanner {
    private const val MAX_FILES = 10_000

    /** Returns a JSON array of {uri, name, size}; name is relative to the folder. */
    @JvmStatic
    fun scanDirectory(context: Context, uri: String): String {
        val files = JSONArray()
        try {
            val tree = Uri.parse(uri)
            walk(context, tree, DocumentsContract.getTreeDocumentId(tree), "", files)
        } catch (e: Exception) {
            android.util.Log.w("FolderScanner", "Could not scan folder", e)
        }
        return files.toString()
    }

    private fun walk(context: Context, tree: Uri, documentId: String, prefix: String, out: JSONArray) {
        val children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, documentId)
        val columns = arrayOf(Document.COLUMN_DOCUMENT_ID, Document.COLUMN_DISPLAY_NAME, Document.COLUMN_MIME_TYPE, Document.COLUMN_SIZE)
        context.contentResolver.query(children, columns, null, null, null)?.use { cursor ->
            while (cursor.moveToNext() && out.length() < MAX_FILES) {
                val id = cursor.getString(0) ?: continue
                val name = prefix + (cursor.getString(1) ?: "file")
                if (cursor.getString(2) == Document.MIME_TYPE_DIR) {
                    walk(context, tree, id, "$name/", out)
                } else {
                    out.put(
                        JSONObject()
                            .put("uri", DocumentsContract.buildDocumentUriUsingTree(tree, id).toString())
                            .put("name", name)
                            .put("size", cursor.getLong(3))
                    )
                }
            }
        }
    }
}
