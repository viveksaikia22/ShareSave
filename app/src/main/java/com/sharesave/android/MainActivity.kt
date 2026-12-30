package com.sharesave.android

import android.os.Bundle
import android.view.Gravity
import android.widget.Button
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.TextView
import android.widget.Toast
import androidx.activity.ComponentActivity
import androidx.lifecycle.lifecycleScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)

        val pad = (24 * resources.displayMetrics.density).toInt()
        val root = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            gravity = Gravity.CENTER_VERTICAL
            setPadding(pad, pad, pad, pad)
        }

        val heading = TextView(this).apply {
            text = "ShareSave is ready"
            textSize = 24f
        }

        val subtitle = TextView(this).apply {
            text = "Open X or Reddit, tap Share -> Share via -> ShareSave to save videos straight to Movies/ShareSave. Or paste a link below:"
            textSize = 14f
            setPadding(0, pad / 2, 0, pad)
        }

        val input = EditText(this).apply {
            hint = "Paste x.com or reddit.com link"
            setSingleLine(true)
        }

        val button = Button(this).apply {
            text = "Download HD Video"
            setOnClickListener {
                val url = input.text.toString().trim()
                if (url.isBlank()) {
                    Toast.makeText(this@MainActivity, "Paste an X or Reddit link first", Toast.LENGTH_SHORT).show()
                    return@setOnClickListener
                }
                isEnabled = false
                text = "Finding video..."
                lifecycleScope.launch {
                    try {
                        val resolved = withContext(Dispatchers.IO) { VideoExtractor.extract(url) }
                        VideoExtractor.enqueueDownload(this@MainActivity, resolved)
                        Toast.makeText(this@MainActivity, "Saving to Movies/ShareSave", Toast.LENGTH_SHORT).show()
                        input.setText("")
                    } catch (e: Exception) {
                        Toast.makeText(this@MainActivity, e.message ?: "Download failed", Toast.LENGTH_LONG).show()
                    } finally {
                        isEnabled = true
                        text = "Download HD Video"
                    }
                }
            }
        }

        root.addView(heading)
        root.addView(subtitle)
        root.addView(input)
        root.addView(button)
        setContentView(root)
    }
}