import { describe, expect, it, vi } from "vitest";

const { proxyMiddleware, createProxyMiddleware } = vi.hoisted(() => {
  const proxyMiddleware = () => {};
  return { proxyMiddleware, createProxyMiddleware: vi.fn(() => proxyMiddleware) };
});

vi.mock("http-proxy-middleware", () => ({
  createProxyMiddleware,
}));

import setupProxy from "./setupProxy";

describe("setupProxy", () => {
  it("mounts the http-proxy-middleware v2 named export without throwing", () => {
    const use = vi.fn();
    const app = { use };

    expect(() => setupProxy(app)).not.toThrow();

    expect(createProxyMiddleware).toHaveBeenCalledWith(
      ["/login", "/callback", "/logout", "/checkAuth", "graphql"],
      expect.objectContaining({ changeOrigin: true })
    );
    expect(use).toHaveBeenCalledWith(proxyMiddleware);
  });
});
