import { Code, ConnectError } from "@zitadel/client";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { registerUser, registerUserAndLinkToIDP } from "./register";

// Mock all the dependencies
vi.mock("next/headers", () => ({
  headers: vi.fn(),
  cookies: vi.fn(),
}));

vi.mock("../service-url", () => ({
  getServiceConfig: vi.fn(),
}));

vi.mock("../zitadel", () => ({
  addHumanUser: vi.fn(),
  addIDPLink: vi.fn(),
  getLoginSettings: vi.fn(),
  getUserByID: vi.fn(),
  listAuthenticationMethodTypes: vi.fn(),
}));

vi.mock("./cookie", () => ({
  createSessionAndUpdateCookie: vi.fn(),
  createSessionForIdpAndUpdateCookie: vi.fn(),
}));

vi.mock("../fingerprint", () => ({
  getOrSetFingerprintId: vi.fn(),
}));

vi.mock("../client", () => ({
  completeFlowOrGetUrl: vi.fn(),
}));

vi.mock("../verify-helper", () => ({
  checkEmailVerification: vi.fn(),
  checkMFAFactors: vi.fn(),
}));

// this returns the key itself that can be checked not the translated value
vi.mock("next-intl/server", () => ({
  getTranslations: vi.fn(() => (key: string) => key),
  getLocale: vi.fn(),
}));

describe("registerUser preferred language", () => {
  // Mock modules
  let mockHeaders: any;
  let mockCookies: any;
  let mockGetServiceConfig: any;
  let mockGetLoginSettings: any;
  let mockAddHumanUser: any;
  let mockAddIDPLink: any;
  let mockCreateSessionAndUpdateCookie: any;
  let mockCreateSessionForIdpAndUpdateCookie: any;
  let mockListAuthenticationMethodTypes: any;
  let mockGetOrSetFingerprintId: any;
  let mockCheckMFAFactors: any;
  let mockGetLocale: any;

  const requestHeaders = new Map<string, string>();

  beforeEach(async () => {
    vi.clearAllMocks();
    requestHeaders.clear();

    // Import mocked modules
    const { headers, cookies } = await import("next/headers");
    const { getServiceConfig } = await import("../service-url");
    const { addHumanUser, addIDPLink, getLoginSettings, listAuthenticationMethodTypes } = await import("../zitadel");
    const { createSessionAndUpdateCookie, createSessionForIdpAndUpdateCookie } = await import("./cookie");
    const { getOrSetFingerprintId } = await import("../fingerprint");
    const { checkMFAFactors } = await import("../verify-helper");
    const { getLocale } = await import("next-intl/server");

    // Setup mocks
    mockHeaders = vi.mocked(headers);
    mockCookies = vi.mocked(cookies);
    mockGetServiceConfig = vi.mocked(getServiceConfig);
    mockGetLoginSettings = vi.mocked(getLoginSettings);
    mockAddHumanUser = vi.mocked(addHumanUser);
    mockAddIDPLink = vi.mocked(addIDPLink);
    mockCreateSessionAndUpdateCookie = vi.mocked(createSessionAndUpdateCookie);
    mockCreateSessionForIdpAndUpdateCookie = vi.mocked(createSessionForIdpAndUpdateCookie);
    mockListAuthenticationMethodTypes = vi.mocked(listAuthenticationMethodTypes);
    mockGetOrSetFingerprintId = vi.mocked(getOrSetFingerprintId);
    mockCheckMFAFactors = vi.mocked(checkMFAFactors);
    mockGetLocale = vi.mocked(getLocale);

    // Default mock implementations
    mockHeaders.mockResolvedValue({ get: (name: string) => requestHeaders.get(name) ?? null } as any);
    mockCookies.mockResolvedValue({ set: vi.fn() } as any);
    mockGetServiceConfig.mockReturnValue({ serviceConfig: { baseUrl: "https://api.example.com" } });
    mockGetLoginSettings.mockResolvedValue({ allowRegister: true, allowLocalAuthentication: true });
    mockGetLocale.mockResolvedValue("de");
    mockAddHumanUser.mockResolvedValue({ userId: "user123" });
    mockAddIDPLink.mockResolvedValue({});
    mockGetOrSetFingerprintId.mockResolvedValue("fingerprint123");
    mockListAuthenticationMethodTypes.mockResolvedValue({ authMethodTypes: [] });
    mockCheckMFAFactors.mockResolvedValue(undefined);

    const session = {
      id: "session123",
      factors: {
        user: {
          id: "user123",
          loginName: "user@example.com",
          organizationId: "org123",
        },
      },
    };
    mockCreateSessionAndUpdateCookie.mockResolvedValue({ session });
    mockCreateSessionForIdpAndUpdateCookie.mockResolvedValue(session);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("registerUser", () => {
    test("should set the current UI locale as the preferred language of the new user", async () => {
      mockGetLocale.mockResolvedValue("de");

      await registerUser({
        email: "user@example.com",
        firstName: "Max",
        lastName: "Muster",
        organization: "org123",
      });

      expect(mockAddHumanUser).toHaveBeenCalledWith(expect.objectContaining({ preferredLanguage: "de" }));
    });

    test("should fall back to the accept-language header when the locale cannot be resolved", async () => {
      mockGetLocale.mockRejectedValue(new Error("no request context"));
      requestHeaders.set("accept-language", "fr-CH,fr;q=0.9,en;q=0.8");

      await registerUser({
        email: "user@example.com",
        firstName: "Max",
        lastName: "Muster",
        organization: "org123",
      });

      expect(mockAddHumanUser).toHaveBeenCalledWith(expect.objectContaining({ preferredLanguage: "fr-CH" }));
    });

    test("should register the user without a preferred language when none can be resolved", async () => {
      mockGetLocale.mockRejectedValue(new Error("no request context"));

      await registerUser({
        email: "user@example.com",
        firstName: "Max",
        lastName: "Muster",
        organization: "org123",
      });

      expect(mockAddHumanUser).toHaveBeenCalledWith(expect.objectContaining({ preferredLanguage: undefined }));
    });
  });

  describe("registerUser session creation retry (projection lag)", () => {
    test("should retry session creation when it fails with NotFound and succeed afterwards", async () => {
      const session = {
        id: "session123",
        factors: {
          user: {
            id: "user123",
            loginName: "user@example.com",
            organizationId: "org123",
          },
        },
      };
      mockCreateSessionAndUpdateCookie
        .mockRejectedValueOnce(new ConnectError("user not found", Code.NotFound))
        .mockResolvedValueOnce({ session });

      const result = await registerUser({
        email: "user@example.com",
        firstName: "Max",
        lastName: "Muster",
        organization: "org123",
      });

      expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalledTimes(2);
      expect(result).not.toHaveProperty("error");
    });

    test("should not retry session creation on errors other than NotFound", async () => {
      mockCreateSessionAndUpdateCookie.mockRejectedValue(new ConnectError("internal", Code.Internal));

      await expect(
        registerUser({
          email: "user@example.com",
          firstName: "Max",
          lastName: "Muster",
          organization: "org123",
        }),
      ).rejects.toThrow();

      expect(mockCreateSessionAndUpdateCookie).toHaveBeenCalledTimes(1);
    });
  });

  describe("registerUserAndLinkToIDP", () => {
    test("should set the current UI locale as the preferred language of the new user", async () => {
      mockGetLocale.mockResolvedValue("ja");

      await registerUserAndLinkToIDP({
        email: "user@example.com",
        firstName: "Max",
        lastName: "Muster",
        organization: "org123",
        idpIntent: { idpIntentId: "intent123", idpIntentToken: "token123" },
        idpUserId: "idpUser123",
        idpId: "idp123",
        idpUserName: "user@example.com",
      });

      expect(mockAddHumanUser).toHaveBeenCalledWith(expect.objectContaining({ preferredLanguage: "ja" }));
    });
  });
});
