chrome.runtime.onInstalled.addListener(() => {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});
});

chrome.action.onClicked.addListener(async (tab) => {
  if (!tab.id) return;

  await chrome.sidePanel.open({ tabId: tab.id });
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "GET_ACTIVE_TAB") {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      sendResponse({
        tabId: tab?.id,
        url: tab?.url,
        title: tab?.title,
        windowId: tab?.windowId
      });
    });

    return true;
  }

  if (message?.type === "CAPTURE_VISIBLE_TAB") {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      if (!tab?.windowId) {
        sendResponse({ ok: false, error: "No active tab is available for screenshot capture." });
        return;
      }

      chrome.tabs.captureVisibleTab(
        tab.windowId,
        { format: "jpeg", quality: 45 },
        (dataUrl) => {
          const error = chrome.runtime.lastError;
          if (error) {
            sendResponse({ ok: false, error: error.message });
            return;
          }

          sendResponse({ ok: true, dataUrl });
        }
      );
    });

    return true;
  }

  if (message?.type === "INJECT_CONTENT_SCRIPT") {
    chrome.scripting.executeScript(
      {
        target: { tabId: message.tabId },
        files: ["src/contentScript.js"]
      },
      () => {
        const error = chrome.runtime.lastError;
        if (error) {
          sendResponse({ ok: false, error: error.message });
          return;
        }

        sendResponse({ ok: true });
      }
    );

    return true;
  }

  return false;
});
