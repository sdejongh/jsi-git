/// <reference types="vite/client" />

/** False in builds made by the Tauri CLI, where the mock backend is compiled out. */
declare const __BROWSER_MOCK__: boolean;
