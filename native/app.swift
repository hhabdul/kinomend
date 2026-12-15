// Take One.app: a native window onto the studio running on this Mac.
// The studio itself is a local server (kept running by launchd); this window shows it, saves downloads,
// opens outside links in the browser, and waits politely while the studio starts or restarts after an update.
import Cocoa
import WebKit

let studioURL: URL = {
  guard let text = Bundle.main.object(forInfoDictionaryKey: "TakeOneURL") as? String, let url = URL(string: text) else {
    NSLog("Take One: no TakeOneURL in Info.plist; using http://127.0.0.1:3777")
    return URL(string: "http://127.0.0.1:3777")!
  }
  return url
}()
let retryScheme = "takeone-retry"

final class AppDelegate: NSObject, NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
  var window: NSWindow!
  var web: WKWebView!
  var waitTimer: Timer?
  var waitedSeconds = 0
  var askedToStart = false
  var probing = false
  var crashes = 0

  func applicationDidFinishLaunching(_ note: Notification) {
    buildMenu()
    let config = WKWebViewConfiguration()
    config.websiteDataStore = .default()
    config.mediaTypesRequiringUserActionForPlayback = []
    web = WKWebView(frame: .zero, configuration: config)
    web.navigationDelegate = self
    web.uiDelegate = self
    web.allowsMagnification = true
    web.allowsBackForwardNavigationGestures = true

    window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 860),
                      styleMask: [.titled, .closable, .miniaturizable, .resizable],
                      backing: .buffered, defer: false)
    window.title = "Take One"
    window.minSize = NSSize(width: 720, height: 520)
    window.contentView = web
    window.tabbingMode = .disallowed
    if !window.setFrameUsingName("TakeOneMain") { window.center() }
    window.setFrameAutosaveName("TakeOneMain")
    window.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    openStudio()
  }

  func applicationShouldTerminateAfterLastWindowClosed(_ app: NSApplication) -> Bool { true }

  // MARK: Starting

  /// Shows the studio once it answers; until then, a quiet "Starting" page.
  func openStudio() {
    waitTimer?.invalidate()
    probe { up in
      if up { self.web.load(URLRequest(url: studioURL)) } else { self.waitForStudio() }
    }
  }

  /// Every wait starts fresh: up to 90 seconds, with one request to launchd to start the studio.
  func waitForStudio() {
    showPage(title: "Starting Take One", body: "This takes a few seconds.", spinner: true)
    waitTimer?.invalidate()
    waitedSeconds = 0
    askedToStart = false
    startService()
    waitTimer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] timer in
      guard let self, timer.isValid else { timer.invalidate(); return }
      self.waitedSeconds += 1
      if self.probing { return }
      self.probe { up in
        // A late answer from an earlier wait must not replace what is on screen now.
        guard timer.isValid else { return }
        if up {
          timer.invalidate()
          self.web.load(URLRequest(url: studioURL))
        } else if self.waitedSeconds >= 90 {
          timer.invalidate()
          let log = ("~/Library/Logs/Take One/studio.log" as NSString).expandingTildeInPath
          self.showPage(title: "Take One didn’t start",
                        body: "Its log is in \(log). Try again, or run the installer again to repair it.",
                        spinner: false, retry: true)
        }
      }
    }
  }

  /// True once the studio answers. A server error still counts: the studio is running, and its page says what went wrong.
  func probe(_ done: @escaping (Bool) -> Void) {
    var request = URLRequest(url: studioURL.appendingPathComponent("api/settings"))
    request.timeoutInterval = 2
    probing = true
    URLSession.shared.dataTask(with: request) { _, response, _ in
      let code = (response as? HTTPURLResponse)?.statusCode ?? 0
      let ok = code == 200 || code >= 500
      DispatchQueue.main.async { self.probing = false; done(ok) }
    }.resume()
  }

  /// Asks launchd to start the studio now, in case it was stopped. If the background service isn't set up, says so.
  func startService() {
    if askedToStart { return }
    askedToStart = true
    let task = Process()
    task.executableURL = URL(fileURLWithPath: "/bin/launchctl")
    task.arguments = ["kickstart", "gui/\(getuid())/com.takeone.app"]
    task.standardOutput = FileHandle.nullDevice
    task.standardError = FileHandle.nullDevice
    task.terminationHandler = { [weak self] done in
      guard done.terminationStatus != 0 else { return }
      NSLog("Take One: launchctl kickstart exited %d", done.terminationStatus)
      DispatchQueue.main.async { self?.serviceMissing() }
    }
    do { try task.run() } catch {
      NSLog("Take One: couldn't run launchctl: %@", error.localizedDescription)
      serviceMissing()
    }
  }

  func serviceMissing() {
    waitTimer?.invalidate()
    showPage(title: "Take One isn’t set up to run",
             body: "Its background service is missing. Run the installer again to repair it; your library is kept.",
             spinner: false, retry: true)
  }

  func showPage(title: String, body: String, spinner: Bool, retry: Bool = false) {
    let esc = { (s: String) in s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;") }
    let html = """
    <!doctype html><html><head><meta charset="utf-8"><style>
    :root { color-scheme: light dark; }
    body { margin: 0; height: 100vh; display: grid; place-items: center; font: 15px -apple-system, system-ui, sans-serif;
           background: Canvas; color: CanvasText; -webkit-user-select: none; }
    main { display: grid; justify-items: center; gap: 10px; max-width: 420px; padding: 24px; text-align: center; }
    h1 { margin: 6px 0 0; font-size: 22px; font-weight: 600; letter-spacing: -0.02em; }
    p { margin: 0; opacity: .6; line-height: 1.45; }
    .spin { width: 22px; height: 22px; border-radius: 50%; border: 2.5px solid color-mix(in srgb, CanvasText 18%, transparent);
            border-top-color: #ff6a00; animation: s .8s linear infinite; }
    @keyframes s { to { transform: rotate(360deg); } }
    @media (prefers-reduced-motion: reduce) { .spin { animation-duration: 2.4s; } }
    a { margin-top: 10px; padding: 9px 18px; border-radius: 999px; background: CanvasText; color: Canvas; text-decoration: none; font-weight: 600; }
    </style></head><body><main>
    \(spinner ? "<div class=\"spin\" role=\"progressbar\" aria-label=\"Starting\"></div>" : "")
    <h1>\(esc(title))</h1><p>\(esc(body))</p>
    \(retry ? "<a href=\"\(retryScheme):now\">Try again</a>" : "")
    </main></body></html>
    """
    web.loadHTMLString(html, baseURL: nil)
  }

  // MARK: Navigation

  func isStudio(_ url: URL?) -> Bool {
    guard let url else { return false }
    return url.host == studioURL.host && url.port == studioURL.port
  }

  func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
               decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
    guard let url = action.request.url else { decisionHandler(.allow); return }
    if url.scheme == retryScheme { decisionHandler(.cancel); crashes = 0; openStudio(); return }
    if action.shouldPerformDownload { decisionHandler(.download); return }
    let web = url.scheme == "http" || url.scheme == "https"
    if web && !isStudio(url) && action.targetFrame?.isMainFrame != false {
      NSWorkspace.shared.open(url)
      decisionHandler(.cancel)
      return
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
               decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
    let disposition = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition") ?? ""
    if disposition.lowercased().hasPrefix("attachment") || !response.canShowMIMEType {
      decisionHandler(.download)
    } else {
      decisionHandler(.allow)
    }
  }

  func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) {
    download.delegate = self
  }

  func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) {
    download.delegate = self
  }

  /// The studio stopped answering (it restarts after an update): wait for it, then come back.
  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    failed(error)
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    failed(error)
  }

  func failed(_ error: Error) {
    let e = error as NSError
    // Cancelled loads, and pages that turned into downloads, aren't failures.
    if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
    if e.code == NSURLErrorCannotConnectToHost || e.code == NSURLErrorNetworkConnectionLost || e.code == NSURLErrorTimedOut {
      waitForStudio()
      return
    }
    NSLog("Take One: page didn't load: %@", e.localizedDescription)
    showPage(title: "This page didn’t load", body: e.localizedDescription, spinner: false, retry: true)
  }

  func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
    crashes += 1
    if crashes <= 3 { webView.reload(); return }
    showPage(title: "Take One’s window keeps closing", body: "Try again, or quit Take One and open it again.", spinner: false, retry: true)
  }

  /// Links that open a new window: the studio's own pages stay here, everything else goes to the browser.
  func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
               for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
    if let url = action.request.url {
      if isStudio(url) { webView.load(action.request) } else { NSWorkspace.shared.open(url) }
    }
    return nil
  }

  // MARK: Downloads

  func download(_ download: WKDownload, decideDestinationUsing response: URLResponse,
                suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
    let folder = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
    let name = (suggestedFilename as NSString).lastPathComponent
    let base = (name as NSString).deletingPathExtension
    let ext = (name as NSString).pathExtension
    var target = folder.appendingPathComponent(name.isEmpty ? "Take One download" : name)
    var n = 2
    while FileManager.default.fileExists(atPath: target.path) {
      target = folder.appendingPathComponent(ext.isEmpty ? "\(base) \(n)" : "\(base) \(n).\(ext)")
      n += 1
    }
    completionHandler(target)
  }

  func downloadDidFinish(_ download: WKDownload) {
    // Makes the Downloads stack in the Dock bounce, as Safari does.
    if let path = download.progress.fileURL?.path {
      DistributedNotificationCenter.default().post(name: .init("com.apple.DownloadFileFinished"), object: path)
    }
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    let alert = NSAlert()
    alert.messageText = "The download didn’t finish"
    alert.informativeText = error.localizedDescription
    alert.beginSheetModal(for: window)
  }

  // MARK: Panels the page asks for

  func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
    let alert = NSAlert()
    alert.messageText = message
    alert.beginSheetModal(for: window) { _ in completionHandler() }
  }

  func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
    let alert = NSAlert()
    alert.messageText = message
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn) }
  }

  func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
    let alert = NSAlert()
    alert.messageText = prompt
    let field = NSTextField(frame: NSRect(x: 0, y: 0, width: 280, height: 24))
    field.stringValue = defaultText ?? ""
    alert.accessoryView = field
    alert.addButton(withTitle: "OK")
    alert.addButton(withTitle: "Cancel")
    alert.beginSheetModal(for: window) { completionHandler($0 == .alertFirstButtonReturn ? field.stringValue : nil) }
  }

  func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters,
               initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
    let panel = NSOpenPanel()
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection
    panel.canChooseDirectories = parameters.allowsDirectories
    panel.canChooseFiles = true
    panel.beginSheetModal(for: window) { completionHandler($0 == .OK ? panel.urls : nil) }
  }

  // MARK: Menu

  @objc func reloadStudio(_ sender: Any?) {
    if isStudio(web.url) { web.reload() } else { askedToStart = false; openStudio() }
  }
  @objc func openInBrowser(_ sender: Any?) { NSWorkspace.shared.open(isStudio(web.url) ? web.url! : studioURL) }
  @objc func zoomIn(_ sender: Any?) { web.pageZoom = min(web.pageZoom + 0.1, 3) }
  @objc func zoomOut(_ sender: Any?) { web.pageZoom = max(web.pageZoom - 0.1, 0.5) }
  @objc func actualSize(_ sender: Any?) { web.pageZoom = 1 }
  @objc func goBack(_ sender: Any?) { web.goBack() }
  @objc func goForward(_ sender: Any?) { web.goForward() }

  func buildMenu() {
    let main = NSMenu()
    func submenu(_ title: String, _ items: [NSMenuItem]) {
      let holder = NSMenuItem()
      let menu = NSMenu(title: title)
      items.forEach(menu.addItem)
      holder.submenu = menu
      main.addItem(holder)
    }
    func item(_ title: String, _ action: Selector?, _ key: String = "", _ mods: NSEvent.ModifierFlags = .command) -> NSMenuItem {
      let i = NSMenuItem(title: title, action: action, keyEquivalent: key)
      i.keyEquivalentModifierMask = mods
      return i
    }
    let hideOthers = item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option])
    submenu("Take One", [
      item("About Take One", #selector(NSApplication.orderFrontStandardAboutPanel(_:))),
      .separator(),
      item("Hide Take One", #selector(NSApplication.hide(_:)), "h"),
      hideOthers,
      item("Show All", #selector(NSApplication.unhideAllApplications(_:))),
      .separator(),
      item("Quit Take One", #selector(NSApplication.terminate(_:)), "q"),
    ])
    submenu("File", [
      item("Open in Browser", #selector(openInBrowser(_:)), "o", [.command, .shift]),
      .separator(),
      item("Close Window", #selector(NSWindow.performClose(_:)), "w"),
    ])
    submenu("Edit", [
      item("Undo", Selector(("undo:")), "z"),
      item("Redo", Selector(("redo:")), "z", [.command, .shift]),
      .separator(),
      item("Cut", #selector(NSText.cut(_:)), "x"),
      item("Copy", #selector(NSText.copy(_:)), "c"),
      item("Paste", #selector(NSText.paste(_:)), "v"),
      item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift]),
      item("Select All", #selector(NSText.selectAll(_:)), "a"),
    ])
    submenu("View", [
      item("Reload", #selector(reloadStudio(_:)), "r"),
      .separator(),
      item("Actual Size", #selector(actualSize(_:)), "0"),
      item("Zoom In", #selector(zoomIn(_:)), "+"),
      item("Zoom Out", #selector(zoomOut(_:)), "-"),
      .separator(),
      item("Back", #selector(goBack(_:)), "["),
      item("Forward", #selector(goForward(_:)), "]"),
      .separator(),
      item("Enter Full Screen", #selector(NSWindow.toggleFullScreen(_:)), "f", [.command, .control]),
    ])
    let windowMenu = NSMenu(title: "Window")
    windowMenu.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
    windowMenu.addItem(item("Zoom", #selector(NSWindow.performZoom(_:))))
    windowMenu.addItem(.separator())
    windowMenu.addItem(item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))))
    let windowHolder = NSMenuItem()
    windowHolder.submenu = windowMenu
    main.addItem(windowHolder)
    NSApp.windowsMenu = windowMenu
    NSApp.mainMenu = main
  }
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(.regular)
app.run()
