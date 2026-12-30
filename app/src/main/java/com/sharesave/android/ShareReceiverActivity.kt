package com.sharesave.android

import android.app.DownloadManager
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

data class ResolvedVideo(
    val title: String,
    val videoUrl: String,
    val audioUrl: String? = null
)

/**
 * Downmio-style Android Share Sheet receiver.
 * Appears in Android "Share via" for X, Reddit, and any app sharing text/plain links.
 * Works completely standalone on-device (no backend server required for X & Reddit video downloads).
 */
class ShareReceiverActivity : ComponentActivity() {

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        if (intent?.action == Intent.ACTION_SEND && intent.type == "text/plain") {
            val sharedText = intent.getStringExtra(Intent.EXTRA_TEXT).orEmpty()
            if (sharedText.isNotBlank()) {
                handleSharedLink(sharedText)
                return
            }
        }
        finish()
    }

    private fun handleSharedLink(sharedText: String) {
        Toast.makeText(this, "ShareSave: Finding HD video...", Toast.LENGTH_SHORT).show()

        lifecycleScope.launch {
            try {
                val resolved = withContext(Dispatchers.IO) {
                    VideoExtractor.extract(sharedText)
                }
                VideoExtractor.enqueueDownload(this@ShareReceiverActivity, resolved)
                Toast.makeText(
                    this@ShareReceiverActivity,
                    "Downloading to Movies/ShareSave",
                    Toast.LENGTH_SHORT
                ).show()
            } catch (e: Exception) {
                Toast.makeText(
                    this@ShareReceiverActivity,
                    e.message ?: "Could not find a video in this link",
                    Toast.LENGTH_LONG
                ).show()
            } finally {
                finish()
            }
        }
    }
}

object VideoExtractor {
    // Optional: set to your PUBLIC deployed ShareSave Cloud Run URL if you want server-side Reddit audio merging
    private const val OPTIONAL_MUX_SERVER = ""
    private const val UA = "ShareSaveAndroid/1.0"

    fun extract(rawInput: String): ResolvedVideo {
        val url = Regex("https?://[^\\s\"'<>()]+", RegexOption.IGNORE_CASE)
            .find(rawInput)?.value?.trimEnd('.', ',', '!', '?', ';', ':')
            ?: throw IllegalArgumentException("No valid X or Reddit link found")

        val finalUrl = if (url.contains("t.co/") || url.contains("/s/") || url.contains("redd.it/")) {
            followRedirects(url)
        } else {
            url
        }

        val lower = finalUrl.lowercase()
        return when {
            lower.contains("x.com/") || lower.contains("twitter.com/") -> extractFromX(finalUrl)
            lower.contains("reddit.com/") -> extractFromReddit(finalUrl)
            else -> throw IllegalArgumentException("Share a video link from X or Reddit")
        }
    }

    private fun extractFromX(url: String): ResolvedVideo {
        val id = Regex("/status(?:es)?/(\\d{5,25})").find(url)?.groupValues?.get(1)
            ?: throw IllegalArgumentException("Could not find X post ID")

        val json = JSONObject(httpGet("https://api.fxtwitter.com/status/$id"))
        val tweet = json.optJSONObject("tweet")
            ?: throw IllegalStateException("Could not load X post")
        val videos = tweet.optJSONObject("media")?.optJSONArray("videos")
        if (videos == null || videos.length() == 0) {
            throw IllegalStateException("No video found in this X post")
        }

        val first = videos.getJSONObject(0)
        val variants = first.optJSONArray("variants")
        var bestUrl = first.optString("url", "")
        var bestBitrate = -1L

        if (variants != null) {
            for (i in 0 until variants.length()) {
                val v = variants.getJSONObject(i)
                val ct = v.optString("content_type", "")
                val vUrl = v.optString("url", "")
                val br = v.optLong("bitrate", 0L)
                if ((ct == "video/mp4" || vUrl.contains(".mp4")) && br >= bestBitrate && vUrl.startsWith("https://")) {
                    bestBitrate = br
                    bestUrl = vUrl
                }
            }
        }

        if (bestUrl.isBlank()) {
            throw IllegalStateException("No downloadable MP4 stream found")
        }

        val text = tweet.optString("text", "x_video_$id")
            .replace(Regex("https?://t\\.co/\\S+"), "")
            .trim()
            .ifBlank { "x_video_$id" }

        return ResolvedVideo(title = text, videoUrl = bestUrl)
    }

    private fun extractFromReddit(url: String): ResolvedVideo {
        val postId = Regex("/comments/([a-zA-Z0-9]+)").find(url)?.groupValues?.get(1)
            ?: throw IllegalArgumentException("Could not find Reddit post ID")

        val post = fetchRedditPost(postId)
            ?: throw IllegalStateException("Could not load Reddit post")

        val sourcePost = if (
            post.optJSONObject("secure_media")?.optJSONObject("reddit_video") != null ||
            post.optJSONObject("media")?.optJSONObject("reddit_video") != null
        ) {
            post
        } else {
            post.optJSONArray("crosspost_parent_list")?.optJSONObject(0) ?: post
        }

        val video = sourcePost.optJSONObject("secure_media")?.optJSONObject("reddit_video")
            ?: sourcePost.optJSONObject("media")?.optJSONObject("reddit_video")
            ?: sourcePost.optJSONObject("preview")?.optJSONObject("reddit_video_preview")
            ?: throw IllegalStateException("This Reddit post has no native video")

        val fallbackUrl = video.optString("fallback_url", "")
        if (fallbackUrl.isBlank()) {
            throw IllegalStateException("No Reddit video stream found")
        }

        val baseUrl = Regex("^(https://v\\.redd\\.it/[a-zA-Z0-9_-]+)").find(fallbackUrl)?.groupValues?.get(1)
        val audioUrl = if (baseUrl != null && !video.optBoolean("is_gif", false)) {
            val prefix = if (fallbackUrl.contains("CMAF_")) "CMAF" else "DASH"
            listOf(
                "$baseUrl/${prefix}_AUDIO_128.mp4",
                "$baseUrl/${prefix}_AUDIO_64.mp4",
                "$baseUrl/DASH_audio.mp4"
            ).firstOrNull { headOk(it) }
        } else {
            null
        }

        val title = post.optString("title", "reddit_video_$postId").ifBlank { "reddit_video_$postId" }
        return ResolvedVideo(title = title, videoUrl = fallbackUrl, audioUrl = audioUrl)
    }

    private fun fetchRedditPost(postId: String): JSONObject? {
        try {
            val raw = httpGet("https://www.reddit.com/comments/$postId.json?raw_json=1")
            if (raw.trimStart().startsWith("[")) {
                return JSONArray(raw)
                    .optJSONObject(0)
                    ?.optJSONObject("data")
                    ?.optJSONArray("children")
                    ?.optJSONObject(0)
                    ?.optJSONObject("data")
            }
        } catch (_: Exception) {
            // Fall through to Arctic Shift mirror
        }

        return try {
            val raw = httpGet("https://arctic-shift.photon-reddit.com/api/posts/ids?ids=t3_$postId")
            JSONObject(raw).optJSONArray("data")?.optJSONObject(0)
        } catch (_: Exception) {
            null
        }
    }

    fun enqueueDownload(context: Context, resolved: ResolvedVideo) {
        val safeSlug = resolved.title
            .replace(Regex("[^a-zA-Z0-9_-]+"), "_")
            .trim('_')
            .take(40)
            .ifBlank { "video_${System.currentTimeMillis()}" }
        val filename = "sharesave_${safeSlug}.mp4"

        val downloadUri = if (!resolved.audioUrl.isNullOrBlank() && OPTIONAL_MUX_SERVER.startsWith("https://")) {
            val query = "url=${URLEncoder.encode(resolved.videoUrl, "UTF-8")}" +
                "&audioUrl=${URLEncoder.encode(resolved.audioUrl, "UTF-8")}" +
                "&filename=${URLEncoder.encode(filename, "UTF-8")}"
            Uri.parse("$OPTIONAL_MUX_SERVER/api/download?$query")
        } else {
            Uri.parse(resolved.videoUrl)
        }

        val request = DownloadManager.Request(downloadUri)
            .setTitle(resolved.title.take(64))
            .setDescription("Saving HD video via ShareSave")
            .setMimeType("video/mp4")
            .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
            .setDestinationInExternalPublicDir(Environment.DIRECTORY_MOVIES, "ShareSave/$filename")

        val dm = context.getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
        dm.enqueue(request)
    }

    private fun followRedirects(startUrl: String): String {
        var current = startUrl
        repeat(5) {
            val conn = (URL(current).openConnection() as HttpURLConnection).apply {
                instanceFollowRedirects = false
                connectTimeout = 8_000
                readTimeout = 8_000
                setRequestProperty("User-Agent", UA)
            }
            val code = conn.responseCode
            val loc = conn.getHeaderField("Location")
            conn.disconnect()
            if (code in 300..399 && !loc.isNullOrBlank()) {
                current = URL(URL(current), loc).toString()
            } else {
                return current
            }
        }
        return current
    }

    private fun headOk(url: String): Boolean {
        return try {
            val conn = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "HEAD"
                connectTimeout = 4_000
                readTimeout = 4_000
                setRequestProperty("User-Agent", UA)
            }
            val ok = conn.responseCode in 200..299
            conn.disconnect()
            ok
        } catch (_: Exception) {
            false
        }
    }

    private fun httpGet(url: String): String {
        val conn = (URL(url).openConnection() as HttpURLConnection).apply {
            requestMethod = "GET"
            connectTimeout = 10_000
            readTimeout = 10_000
            setRequestProperty("User-Agent", UA)
            setRequestProperty("Accept", "application/json")
        }
        return try {
            val stream = if (conn.responseCode in 200..299) conn.inputStream else conn.errorStream
            stream.bufferedReader().use { it.readText() }
        } finally {
            conn.disconnect()
        }
    }
}