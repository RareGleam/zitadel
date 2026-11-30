import { createServiceForHost } from "@/lib/server/service";
import { addHumanUser, getHostedLoginTranslation, startIdentityProviderFlow } from "@/lib/server/zitadel";
import { TextQueryMethod } from "@zitadel/proto/zitadel/object/v2/object_pb";
import { getLocale } from "next-intl/server";
import { beforeEach, describe, expect, test, vi } from "vitest";

vi.mock("@/lib/server/service", () => ({
  createServiceForHost: vi.fn(),
}));

vi.mock("next-intl/server", () => ({
  getLocale: vi.fn(),
  getTranslations: vi.fn(() => (key: string) => key),
}));

vi.mock("@/lib/server/fingerprint", () => ({
  getUserAgent: vi.fn(),
}));

describe("addHumanUser", () => {
  const add = vi.fn().mockResolvedValue({ userId: "user123" });

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(createServiceForHost).mockResolvedValue({ addHumanUser: add } as any);
  });

  test.each(["de", "fr"])("saves the selected %s locale as the user's preferred language", async (locale) => {
    vi.mocked(getLocale).mockResolvedValue(locale);

    await addHumanUser({
      serviceConfig: { baseUrl: "https://api.example.com" },
      email: "user@example.com",
      firstName: "Test",
      lastName: "User",
      organization: "test-org",
    });

    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({
        profile: expect.objectContaining({ givenName: "Test", familyName: "User", preferredLanguage: locale }),
      }),
    );
  });
});

describe("zitadel queries are case insensitive", () => {
  const serviceConfig = { serviceUrl: "https://api.example.com" } as any;
  let mockCreateServiceForHost: any;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { createServiceForHost } = await import("./service");
    mockCreateServiceForHost = vi.mocked(createServiceForHost);
  });

  describe("getOrgsByDomain", () => {
    test("should look up the organization domain ignoring case", async () => {
      // Regression test for: https://github.com/zitadel/zitadel/issues/12025
      // Domain discovery for "jackson@Example.com" must find the org owning "example.com".
      const listOrganizations = vi.fn().mockResolvedValue({ result: [] });
      mockCreateServiceForHost.mockResolvedValue({ listOrganizations });

      const { getOrgsByDomain } = await import("./zitadel");
      await getOrgsByDomain({ serviceConfig, domain: "Example.com" });

      expect(listOrganizations).toHaveBeenCalledWith(
        {
          queries: [
            {
              query: {
                case: "domainQuery",
                value: { domain: "Example.com", method: TextQueryMethod.EQUALS_IGNORE_CASE },
              },
            },
          ],
        },
        {},
      );
    });
  });

  describe("listUsers", () => {
    test("should search login names ignoring case", async () => {
      const listUsersMock = vi.fn().mockResolvedValue({ result: [], details: {} });
      mockCreateServiceForHost.mockResolvedValue({ listUsers: listUsersMock });

      const { listUsers } = await import("./zitadel");
      await listUsers({ serviceConfig, loginName: "Jackson@Example.com" });

      const { queries } = listUsersMock.mock.calls[0][0];
      expect(queries[0].query.case).toBe("loginNameQuery");
      expect(queries[0].query.value.method).toBe(TextQueryMethod.EQUALS_IGNORE_CASE);
    });

    test("should search user names and emails ignoring case", async () => {
      const listUsersMock = vi.fn().mockResolvedValue({ result: [], details: {} });
      mockCreateServiceForHost.mockResolvedValue({ listUsers: listUsersMock });

      const { listUsers } = await import("./zitadel");
      await listUsers({ serviceConfig, userName: "Jackson", email: "Jackson@Example.com" });

      const { queries } = listUsersMock.mock.calls[0][0];
      const orQueries = queries[0].query.value.queries;
      const methods = orQueries.map((q: any) => q.query.value.method);
      expect(orQueries.map((q: any) => q.query.case)).toEqual(["userNameQuery", "emailQuery"]);
      expect(methods).toEqual([TextQueryMethod.EQUALS_IGNORE_CASE, TextQueryMethod.EQUALS_IGNORE_CASE]);
    });
  });
});

describe("startIdentityProviderFlow", () => {
  const serviceConfig = { baseUrl: "https://api.example.com" } as any;
  let startIdentityProviderIntent: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    const { createServiceForHost } = await import("@/lib/server/service");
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
  let getHostedLoginTranslationRpc: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    getHostedLoginTranslationRpc = vi.fn();
    vi.mocked(createServiceForHost).mockResolvedValue({ getHostedLoginTranslation: getHostedLoginTranslationRpc } as any);
  });

  test("asks the instance level without inheritance, so built-in fallbacks never replace the local locale files", async () => {
    getHostedLoginTranslationRpc.mockResolvedValue({ translations: { common: { title: "custom" } } });

    const result = await getHostedLoginTranslation({ serviceConfig: config("instance-only"), locale: "ko" });

    expect(getHostedLoginTranslationRpc).toHaveBeenCalledTimes(1);
    expect(getHostedLoginTranslationRpc).toHaveBeenCalledWith(
      { level: { case: "instance", value: true }, locale: "ko", ignoreInheritance: true },
      {},
    );
    expect(result).toEqual({ common: { title: "custom" } });
  });

  test("returns an empty set when nothing was customized (the local locale files stay in effect)", async () => {
    getHostedLoginTranslationRpc.mockResolvedValue({});

    expect(await getHostedLoginTranslation({ serviceConfig: config("nothing"), locale: "ko" })).toEqual({});
  });

  test("merges the organization over the instance, each requested without inheritance", async () => {
    getHostedLoginTranslationRpc.mockImplementation(async (req: any) =>
      req.level.case === "instance"
        ? { translations: { common: { title: "instance", back: "instance-back" } } }
        : { translations: { common: { title: "org" } } },
    );

    const result = await getHostedLoginTranslation({ serviceConfig: config("org-merge"), organization: "org1", locale: "ko" });

    expect(getHostedLoginTranslationRpc).toHaveBeenCalledWith(
      { level: { case: "organizationId", value: "org1" }, locale: "ko", ignoreInheritance: true },
      {},
    );
    expect(getHostedLoginTranslationRpc).toHaveBeenCalledWith(
      { level: { case: "instance", value: true }, locale: "ko", ignoreInheritance: true },
      {},
    );
    expect(result).toEqual({ common: { title: "org", back: "instance-back" } });
  });

  test.each([
    ["only the instance customized", { common: { title: "instance" } }, undefined, { common: { title: "instance" } }],
    ["only the organization customized", undefined, { common: { title: "org" } }, { common: { title: "org" } }],
  ])("%s", async (_name, instance, org, expected) => {
    getHostedLoginTranslationRpc.mockImplementation(async (req: any) => ({
      translations: req.level.case === "instance" ? instance : org,
    }));

    const result = await getHostedLoginTranslation({
      serviceConfig: config(`one-side-${_name}`),
      organization: "org1",
      locale: "ko",
    });

    expect(result).toEqual(expected);
  });
});
