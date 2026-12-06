declare namespace ChromeExtensionApi {
  interface LastError {
    message?: string;
  }

  interface Tab {
    id?: number;
    windowId?: number;
    url?: string;
    title?: string;
    active?: boolean;
  }

  interface Port {
    name: string;
    onMessage: {
      addListener: (cb: (message: Record<string, unknown>) => void) => void;
      removeListener: (cb: (message: Record<string, unknown>) => void) => void;
    };
    onDisconnect: {
      addListener: (cb: () => void) => void;
      removeListener: (cb: () => void) => void;
    };
    postMessage: (message: Record<string, unknown>) => void;
    disconnect: () => void;
  }

  interface StorageArea {
    get: (
      keys: string[] | Record<string, unknown> | null,
      cb: (items: Record<string, unknown>) => void,
    ) => void;
    set: (items: Record<string, unknown>, cb?: () => void) => void;
  }

  interface StorageChange {
    oldValue?: unknown;
    newValue?: unknown;
  }

  interface ChromeRoot {
    runtime?: {
      lastError?: LastError;
      connect: (connectInfo: { name: string }) => Port;
      sendMessage: (
        message: Record<string, unknown>,
        cb?: (response: Record<string, unknown> | undefined) => void,
      ) => void;
      onMessage?: {
        addListener: (
          cb: (
            message: Record<string, unknown>,
            sender: unknown,
            sendResponse: (resp?: unknown) => void,
          ) => boolean | void,
        ) => void;
        removeListener: (
          cb: (
            message: Record<string, unknown>,
            sender: unknown,
            sendResponse: (resp?: unknown) => void,
          ) => boolean | void,
        ) => void;
      };
    };
    tabs?: {
      query: (
        queryInfo: { active?: boolean; currentWindow?: boolean },
        cb: (tabs: Tab[]) => void,
      ) => void;
      sendMessage: (
        tabId: number,
        message: Record<string, unknown>,
        cb?: (response: Record<string, unknown> | undefined) => void,
      ) => void;
      update: (tabId: number, props: { url: string }, cb?: (tab: Tab | undefined) => void) => void;
      create: (props: { url: string }, cb?: (tab: Tab | undefined) => void) => void;
      onActivated?: {
        addListener: (cb: (activeInfo: { tabId: number; windowId: number }) => void) => void;
        removeListener: (cb: (activeInfo: { tabId: number; windowId: number }) => void) => void;
      };
      onUpdated?: {
        addListener: (
          cb: (
            tabId: number,
            changeInfo: { status?: string; url?: string; title?: string },
            tab: Tab,
          ) => void,
        ) => void;
        removeListener: (
          cb: (
            tabId: number,
            changeInfo: { status?: string; url?: string; title?: string },
            tab: Tab,
          ) => void,
        ) => void;
      };
    };
    storage?: {
      sync?: StorageArea;
      local?: StorageArea;
      onChanged?: {
        addListener: (
          cb: (changes: Record<string, StorageChange>, areaName: string) => void,
        ) => void;
        removeListener: (
          cb: (changes: Record<string, StorageChange>, areaName: string) => void,
        ) => void;
      };
    };
  }
}

interface Window {
  chrome?: ChromeExtensionApi.ChromeRoot;
}
