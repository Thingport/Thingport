// The tab a site sends the browser back to once the user allows their own app, for a sign-in started in Thingport.

/** Closes it once its sign-in is saved, which leaves the user on Thingport's page: Thingport opened it for this alone.
 *  Not one the user has gone on to another page in meanwhile, its address's query and fragment aside. */
export async function closeCallbackTab(tabId: number | undefined, callbackUrl: string): Promise<void> {
  if (tabId === undefined) return;
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.url) return;
  const url = new URL(tab.url);
  if (`${url.origin}${url.pathname}` === callbackUrl) await chrome.tabs.remove(tabId).catch(() => undefined);
}
