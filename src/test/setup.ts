import "@testing-library/jest-dom/vitest";

// The api handler refuses to start without a backend address; these point at a placeholder the
// auth check can reject (the tests that exercise it use 401, never a real connection).
process.env["SUPABASE_URL"] ??= "https://placeholder.supabase.co";
process.env["SUPABASE_PUBLISHABLE_KEY"] ??= "placeholder-anon-key";

Object.defineProperty(window, "scrollTo", {
  writable: true,
  value: () => {},
});

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => {},
  }),
});
