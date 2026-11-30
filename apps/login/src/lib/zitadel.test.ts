import { beforeEach, describe, expect, test, vi } from "vitest";
import { createServiceForHost } from "./service";
import { getHostedLoginTranslation, startIdentityProviderFlow } from "./zitadel";

vi.mock("./service", () => ({
  createServiceForHost: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(),
}));

vi.mock("./fingerprint", () => ({
  getUserAgent: vi.fn(),
}));

describe("startIdentityProviderFlow", () => {
  const serviceConfig = { baseUrl: "https://api.example.com" } as any;
  let startIdentityProviderIntent: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { createServiceForHost } = await import("./service");
    startIdentityProviderIntent = vi.fn().mockResolvedValue({
      nextStep: { case: "authUrl", value: "https://idp.example.com/auth" },
    });
    vi.mocked(createServiceForHost).mockResolvedValue({ startIdentityProviderIntent } as any);
  });

  test("forwards the login hint to the API", async () => {
    const result = await startIdentityProviderFlow({
      serviceConfig,
      idpId: "idp123",
      urls: { successUrl: "https://login/success", failureUrl: "https://login/failure", loginHint: "user@example.com" },
    });

    expect(result).toEqual({ url: "https://idp.example.com/auth" });
    expect(startIdentityProviderIntent).toHaveBeenCalledWith({
      idpId: "idp123",
      content: {
        case: "urls",
        value: { successUrl: "https://login/success", failureUrl: "https://login/failure", loginHint: "user@example.com" },
      },
    });
  });

  test("drops a login hint the API would reject instead of failing the IdP flow", async () => {
    const loginHint = "a".repeat(201);

    const result = await startIdentityProviderFlow({
      serviceConfig,
      idpId: "idp123",
      urls: { successUrl: "https://login/success", failureUrl: "https://login/failure", loginHint },
    });

    expect(result).toEqual({ url: "https://idp.example.com/auth" });
    expect(startIdentityProviderIntent).toHaveBeenCalledWith({
      idpId: "idp123",
      content: {
        case: "urls",
        value: { successUrl: "https://login/success", failureUrl: "https://login/failure" },
      },
    });
  });

  test("does not set an empty login hint", async () => {
    await startIdentityProviderFlow({
      serviceConfig,
      idpId: "idp123",
      urls: { successUrl: "https://login/success", failureUrl: "https://login/failure", loginHint: "" },
    });

    const value = startIdentityProviderIntent.mock.calls[0][0].content.value;
    expect(value).not.toHaveProperty("loginHint");
  });
});

// rg patch (ADR-0027): only customized translations may come from the API. With inheritance ZITADEL merges its
// built-in set, and for ko (not built in) that is the instance default language — Korean pages showed Japanese.
describe("getHostedLoginTranslation", () => {
  // a separate instanceHost per test keeps the promise cache from leaking between tests
  const config = (host: string) => ({ baseUrl: "https://api.example.com", instanceHost: host }) as any;
  let rpc: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    rpc = vi.fn();
    vi.mocked(createServiceForHost).mockResolvedValue({ getHostedLoginTranslation: rpc } as any);
  });

  test("asks the instance level without inheritance, so built-in fallbacks never replace the local locale files", async () => {
    rpc.mockResolvedValue({ translations: { common: { title: "custom" } } });

    const result = await getHostedLoginTranslation({ serviceConfig: config("instance-only"), locale: "ko" });

    expect(rpc).toHaveBeenCalledTimes(1);
    expect(rpc).toHaveBeenCalledWith({ level: { case: "instance", value: true }, locale: "ko", ignoreInheritance: true }, {});
    expect(result).toEqual({ common: { title: "custom" } });
  });

  test("returns an empty set when nothing was customized (the local locale files stay in effect)", async () => {
    rpc.mockResolvedValue({});

    expect(await getHostedLoginTranslation({ serviceConfig: config("nothing"), locale: "ko" })).toEqual({});
  });

  test("merges the organization over the instance, each requested without inheritance", async () => {
    rpc.mockImplementation(async (req: any) =>
      req.level.case === "instance"
        ? { translations: { common: { title: "instance", back: "instance-back" } } }
        : { translations: { common: { title: "org" } } },
    );

    const result = await getHostedLoginTranslation({ serviceConfig: config("org-merge"), organization: "org1", locale: "ko" });

    expect(rpc).toHaveBeenCalledWith(
      { level: { case: "organizationId", value: "org1" }, locale: "ko", ignoreInheritance: true },
      {},
    );
    expect(rpc).toHaveBeenCalledWith({ level: { case: "instance", value: true }, locale: "ko", ignoreInheritance: true }, {});
    expect(result).toEqual({ common: { title: "org", back: "instance-back" } });
  });

  test("keeps the organization's customizations when the instance has none", async () => {
    rpc.mockImplementation(async (req: any) => (req.level.case === "instance" ? {} : { translations: { common: { title: "org" } } }));

    const result = await getHostedLoginTranslation({ serviceConfig: config("org-only"), organization: "org1", locale: "ko" });

    expect(result).toEqual({ common: { title: "org" } });
  });
});
