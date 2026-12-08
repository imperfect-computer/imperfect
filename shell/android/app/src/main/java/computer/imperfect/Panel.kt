package computer.imperfect

import android.annotation.SuppressLint
import android.graphics.Bitmap
import android.graphics.Outline
import android.os.SystemClock
import android.view.KeyCharacterMap
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewOutlineProvider
import android.view.inputmethod.EditorInfo
import android.webkit.CookieManager
import android.webkit.WebChromeClient
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import androidx.webkit.WebSettingsCompat
import androidx.webkit.WebViewCompat
import androidx.webkit.WebViewFeature
import org.json.JSONObject

/**
 * The floating panel's web view: one real WebView over the page, placed by the
 * page (`imperfectShell.view`) and reporting back to it (`window.imperfectView`).
 * Slack, Gmail, Instagram sign in here and stay signed in: its own cookie
 * profile where the WebView has profiles, kept on disk.
 */
class Panel(private val activity: MainActivity, private val root: FrameLayout, private val page: () -> WebView?) {
  private var view: WebView? = null
  private var radiusPx = 0f

  /** `{url?, rect: {x, y, w, h} | null, radius}` in CSS pixels. */
  fun place(json: String) {
    val o = runCatching { JSONObject(json) }.getOrNull() ?: return
    val rect = o.optJSONObject("rect")
    mini = o.optBoolean("mini")
    val url = o.optString("url", "").takeIf { it.isNotEmpty() && !o.isNull("url") }
    if (rect == null) { view?.visibility = View.GONE; return }
    val v = view ?: make().also { view = it }
    val d = activity.resources.displayMetrics.density
    radiusPx = (o.optDouble("radius", 0.0) * d).toFloat()
    v.layoutParams = FrameLayout.LayoutParams((rect.optDouble("w") * d).toInt(), (rect.optDouble("h") * d).toInt())
    // The page's CSS pixels start at the page view's own corner.
    val at = page()
    v.translationX = (at?.x ?: 0f) + (rect.optDouble("x") * d).toFloat()
    v.translationY = (at?.y ?: 0f) + (rect.optDouble("y") * d).toFloat()
    v.invalidateOutline()
    v.visibility = View.VISIBLE
    if (url != null && url != v.url) v.loadUrl(url)
  }

  /**
   * Minimized, the view is a small window over the page: it takes no touches of its own. A drag moves it (the page is
   * told where it was left, in CSS pixels); a tap tells the page to bring it back.
   */
  private var mini = false
  private var downX = 0f; private var downY = 0f; private var fromX = 0f; private var fromY = 0f; private var moved = false
  private fun drag(v: View, e: MotionEvent): Boolean {
    if (!mini) return false
    val p = page() ?: return true
    val d = activity.resources.displayMetrics.density
    when (e.actionMasked) {
      MotionEvent.ACTION_DOWN -> { downX = e.rawX; downY = e.rawY; fromX = v.translationX; fromY = v.translationY; moved = false }
      MotionEvent.ACTION_MOVE -> {
        if (Math.hypot((e.rawX - downX).toDouble(), (e.rawY - downY).toDouble()) > 8 * d) moved = true
        if (moved) { v.translationX = fromX + e.rawX - downX; v.translationY = fromY + e.rawY - downY }
      }
      MotionEvent.ACTION_UP -> p.evaluateJavascript("window.imperfectViewMini && imperfectViewMini(" +
        (if (moved) "{x:${(v.translationX - p.x) / d},y:${(v.translationY - p.y) / d}}" else "") + ")", null)
    }
    return true
  }

  fun act(what: String) {
    val v = view ?: return
    when (what) {
      "back" -> if (v.canGoBack()) v.goBack()
      "forward" -> if (v.canGoForward()) v.goForward()
      "reload" -> v.reload()
      "close" -> { v.visibility = View.GONE; v.loadUrl("about:blank"); v.clearHistory() }
    }
    tell(v)
  }

  /** The agent's browser: `js` run in this view, its value handed back to the page as `imperfectViewResult(id, json)`. */
  fun eval(id: String, js: String) {
    val back = { json: String? -> page()?.evaluateJavascript("window.imperfectViewResult && window.imperfectViewResult(${JSONObject.quote(id)}, ${JSONObject.quote(json ?: "null")})", null); Unit }
    val v = view ?: return back("{\"error\":\"The browser is not open.\"}")
    v.evaluateJavascript(js) { back(it) }
  }

  /**
   * The agent's browser types as a person does, so the page gets real (trusted) events: each character as the key
   * events a hardware keyboard sends, or, for text no keyboard map holds (accents, emoji), committed through the input
   * connection a soft keyboard uses. A key as a real key event. The page has already focused the field.
   */
  fun type(text: String) {
    val v = view ?: return
    val had = page()?.hasFocus() == true
    v.requestFocus()
    val keys = KeyCharacterMap.load(KeyCharacterMap.VIRTUAL_KEYBOARD).getEvents(text.toCharArray())
    if (keys != null) keys.forEach { v.dispatchKeyEvent(it) }
    else v.onCreateInputConnection(EditorInfo())?.run { beginBatchEdit(); commitText(text, 1); endBatchEdit() }
    if (had) page()?.requestFocus()
  }

  fun key(name: String) {
    val v = view ?: return
    val code = KEYS[name] ?: KeyEvent.keyCodeFromString("KEYCODE_" + name.uppercase())
    if (code == KeyEvent.KEYCODE_UNKNOWN) return type(name)
    val had = page()?.hasFocus() == true
    v.requestFocus()
    val t = SystemClock.uptimeMillis()
    v.dispatchKeyEvent(KeyEvent(t, t, KeyEvent.ACTION_DOWN, code, 0))
    v.dispatchKeyEvent(KeyEvent(t, SystemClock.uptimeMillis(), KeyEvent.ACTION_UP, code, 0))
    if (had) page()?.requestFocus()
  }

  private val KEYS = mapOf("Enter" to KeyEvent.KEYCODE_ENTER, "Escape" to KeyEvent.KEYCODE_ESCAPE, "Tab" to KeyEvent.KEYCODE_TAB,
    "Backspace" to KeyEvent.KEYCODE_DEL, "Delete" to KeyEvent.KEYCODE_FORWARD_DEL, " " to KeyEvent.KEYCODE_SPACE, "Space" to KeyEvent.KEYCODE_SPACE,
    "ArrowUp" to KeyEvent.KEYCODE_DPAD_UP, "ArrowDown" to KeyEvent.KEYCODE_DPAD_DOWN, "ArrowLeft" to KeyEvent.KEYCODE_DPAD_LEFT,
    "ArrowRight" to KeyEvent.KEYCODE_DPAD_RIGHT, "PageUp" to KeyEvent.KEYCODE_PAGE_UP, "PageDown" to KeyEvent.KEYCODE_PAGE_DOWN,
    "Home" to KeyEvent.KEYCODE_MOVE_HOME, "End" to KeyEvent.KEYCODE_MOVE_END)

  fun pause() { CookieManager.getInstance().flush() }

  fun destroy() { view?.let { root.removeView(it); it.destroy() }; view = null }

  private var loading = false
  private fun tell(v: WebView) {
    val p = page() ?: return
    val state = JSONObject()
      .put("url", v.url ?: "").put("title", v.title ?: "")
      .put("canBack", v.canGoBack()).put("canForward", v.canGoForward()).put("loading", loading)
    p.evaluateJavascript("window.imperfectView && window.imperfectView($state)", null)
  }

  @SuppressLint("SetJavaScriptEnabled", "ClickableViewAccessibility")
  private fun make(): WebView {
    val v = WebView(activity)
    // Its own cookies, apart from the page's, where this WebView can (version 121 and later).
    if (WebViewFeature.isFeatureSupported(WebViewFeature.MULTI_PROFILE)) runCatching { WebViewCompat.setProfile(v, "panel") }
    v.settings.javaScriptEnabled = true
    v.settings.domStorageEnabled = true
    v.settings.mediaPlaybackRequiresUserGesture = false
    // A link to a new window loads here (no second window is ever made).
    v.settings.setSupportMultipleWindows(false)
    v.settings.javaScriptCanOpenWindowsAutomatically = true
    // Google refuses sign-in in a WebView that says it is one: drop "; wv" and "Version/x.x".
    v.settings.userAgentString = v.settings.userAgentString
      .replace("; wv", "").replace(Regex("Version/\\d+(\\.\\d+)* "), "")
    if (WebViewFeature.isFeatureSupported(WebViewFeature.REQUESTED_WITH_HEADER_ALLOW_LIST))
      WebSettingsCompat.setRequestedWithHeaderOriginAllowList(v.settings, emptySet())
    CookieManager.getInstance().setAcceptThirdPartyCookies(v, true)
    v.outlineProvider = object : ViewOutlineProvider() {
      override fun getOutline(view: View, outline: Outline) = outline.setRoundRect(0, 0, view.width, view.height, radiusPx)
    }
    v.clipToOutline = true
    v.setOnTouchListener { view, e -> drag(view, e) }
    v.webViewClient = object : WebViewClient() {
      override fun onPageStarted(view: WebView, url: String, favicon: Bitmap?) { loading = true; tell(view) }
      override fun onPageFinished(view: WebView, url: String) { loading = false; tell(view) }
      override fun doUpdateVisitedHistory(view: WebView, url: String, isReload: Boolean) = tell(view)
      // Links the web can't open (imperfect://pair, intent:, mailto:, an app's own link) go to the phone, as in a browser.
      override fun shouldOverrideUrlLoading(view: WebView, request: android.webkit.WebResourceRequest): Boolean {
        if (request.url.scheme in setOf("http", "https", "about", "data", "blob", "javascript")) return false
        runCatching { activity.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, request.url)) }
        return true
      }
      override fun onRenderProcessGone(view: WebView, detail: android.webkit.RenderProcessGoneDetail): Boolean {
        val was = view.url
        destroy()
        page()?.evaluateJavascript("window.imperfectView && window.imperfectView({url:${JSONObject.quote(was ?: "")},title:'',canBack:false,canForward:false,loading:false,gone:true})", null)
        return true
      }
    }
    v.webChromeClient = object : WebChromeClient() {
      override fun onReceivedTitle(view: WebView, title: String?) = tell(view)
      override fun onShowFileChooser(w: WebView, cb: android.webkit.ValueCallback<Array<android.net.Uri>>, p: FileChooserParams) =
        activity.chooseFiles(cb, p)
    }
    v.setDownloadListener { url, agent, disposition, mime, _ -> activity.download(url, agent, disposition, mime) }
    // Placed inside the page's rectangle, which the shell already keeps above the keyboard.
    activity.noInsets(v)
    v.visibility = View.GONE
    root.addView(v)
    return v
  }
}
