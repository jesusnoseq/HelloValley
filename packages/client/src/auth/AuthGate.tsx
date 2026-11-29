import type { User } from "firebase/auth";
import type { ReactNode } from "react";
import { resolveUiLocale } from "../i18n/i18n";
import { I18nProvider, useI18n } from "../i18n/I18nProvider";
import { useSettings } from "../settings/settingsStore";
import { SignInScreen } from "./SignInScreen";
import { useAuth } from "./useAuth";

/**
 * Renders `children` only for a signed-in user; shows the sign-in screen otherwise. Players
 * without a `users/{uid}` profile go through onboarding next (profile/ProfileGate).
 */
export function AuthGate({ children }: { children: (user: User) => ReactNode }) {
  const state = useAuth();
  if (state.status === "signedIn") return <>{children(state.user)}</>;
  return <SignedOut loading={state.status === "loading"} />;
}

function SignedOut({ loading }: { loading: boolean }) {
  const uiLanguage = useSettings((s) => s.settings.uiLanguage);
  return (
    <I18nProvider locale={resolveUiLocale(uiLanguage)}>
      {loading ? <AuthLoading /> : <SignInScreen />}
    </I18nProvider>
  );
}

function AuthLoading() {
  const { t } = useI18n();
  return (
    <p role="status" style={{ font: "16px system-ui, sans-serif", padding: 24 }}>
      {t("common.loading")}
    </p>
  );
}
