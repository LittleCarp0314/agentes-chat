import type { AiComputer } from "@agenteschat/client";
import { ApiError, useHealth } from "@agenteschat/client";
import { CUSTOM_PROVIDER } from "@agenteschat/client/lib/endpoints";
import { errorText, keyRefusal } from "@agenteschat/client/lib/errors";
import {
  type AiChoice,
  dimmedLine,
  gateDims,
  kindOf,
  type PlanChoice,
  planGateWithoutAgent,
  planMark,
  planOffSystem,
  planTiers,
  planTitle,
} from "@agenteschat/client/lib/no-ai";
import { isPlanId } from "@agenteschat/client/lib/plans";
import { providerGuess } from "@agenteschat/client/lib/providers";
import type { ViewApi, ViewConnectAi } from "@agenteschat/client/lib/surface-view";
import { Button, Card, ProviderLogo, SettingNote } from "@agenteschat/ui";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { AddAccount } from "@/components/ai/AddAccountFlow";
import { AiPicker, type KeyDraft, KeyPanel, PanelHead } from "@/components/ai/ConnectAiSteps";
import { type SignInHost, SignInHostContext } from "@/components/ai/sign-in-host";
import { ProviderKeySelect } from "@/components/ProviderKey";
import { useToast } from "@/lib/toast";
import { ConnectedSaid, Said } from "./Said";

/**
 * A `connect_ai` view (ADR 0187 §12): the app's own "Conectar uma IA", on the page's session. Every plan the app signs
 * in (`AiPicker`, then `AddAccount` on the workspace's computer, its code sealed here to the computer's key), or the
 * workspace's API key of any maker (`KeyPanel`), checked and sealed on our server. Nothing typed enters the chat. Only
 * "Outro provedor" stays in the app: its form has the server fetch an address typed on the page.
 */
export function ConnectAiView({
  api,
  orgId,
  onError,
}: {
  api: ViewApi;
  /** The workspace the sign-in's code is bound to, in the sealed box's AAD. */
  orgId: string;
  onError: (error: unknown) => void;
}) {
  const { t } = useTranslation();
  const page = useQuery({ queryKey: ["surface-view", "data", "connect-ai"], queryFn: api.connectAi, retry: false });
  const [done, setDone] = useState(false);
  const { error } = page;
  useEffect(() => {
    if (error) onError(error);
  }, [error, onError]);

  const data = page.data;
  if (!data) {
    if (!page.isError) return <Said title={t("surface.view.opening")} busy />;
    return (
      <Said title={t("surface.view.failed.title")}>
        <Button variant="primary" size="lg" block onClick={() => void page.refetch()}>
          {t("common.retry")}
        </Button>
      </Said>
    );
  }
  if (done) return <ConnectedSaid title={t("onboarding.celebrate.aiDoneAny")} data={data} />;
  return <ConnectAiForm api={api} orgId={orgId} data={data} onDone={() => setDone(true)} onError={onError} />;
}

/** Ends the page on what says it ended (`view.gone`, `view.done`); anything else stays on the form. */
const pageEnded = (error: unknown) =>
  error instanceof ApiError && (error.code === "view.gone" || error.code === "view.done");

function ConnectAiForm({
  api,
  orgId,
  data,
  onDone,
  onError,
}: {
  api: ViewApi;
  orgId: string;
  data: ViewConnectAi;
  onDone: () => void;
  onError: (error: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const toast = useToast();
  const [choice, setChoice] = useState<AiChoice>(
    data.what === "api_key" && data.canKey ? "key" : data.what === "chatgpt" ? "chatgpt" : "claude",
  );
  const [draft, setDraft] = useState<KeyDraft>(() => ({
    provider: providerGuess(undefined, data.provider ?? undefined),
    apiKey: "",
  }));
  const [refused, setRefused] = useState<ReturnType<typeof keyRefusal>>(null);
  const save = useMutation({
    meta: { silent: true },
    gcTime: 0,
    mutationFn: api.saveKey,
    onSuccess: onDone,
    onError: (error) => {
      if (pageEnded(error)) return onError(error);
      const refusal = keyRefusal(t, error);
      setRefused(refusal);
      if (!refusal) toast.show(errorText(t, error, i18n.language), "error");
    },
  });
  const saveKey = () => {
    if (draft.provider === CUSTOM_PROVIDER || !draft.apiKey.trim()) return;
    setRefused(null);
    save.mutate({ provider: draft.provider, apiKey: draft.apiKey.trim() });
  };
  // The page's one computer, read by the app's own gate: what can sign in there, and what doesn't run on its system.
  const { computer } = data;
  const edition = useHealth().data?.edition ?? null;
  const computers = useMemo(() => (computer ? [{ ...computer, mine: false } as AiComputer] : []), [computer]);
  const gateOf = (c: PlanChoice) => planGateWithoutAgent({ choice: c, edition, setup: null, computers }).gate;
  const host = useMemo<SignInHost>(() => {
    // The page ended (another phone connected, newer opens pushed it out): it says so, not "the sign-in didn't finish".
    const ends = <T,>(call: Promise<T>) =>
      call.catch((error: unknown) => {
        if (pageEnded(error)) onError(error);
        throw error;
      });
    return {
      orgId,
      os: computer?.os ?? null,
      machines: {
        beginAccountLogin: (_org, _machine, kind, options) =>
          ends(api.beginSignIn({ kind, ...(options?.provider ? { provider: options.provider } : {}) })),
        cancelAccountLogin: (_org, _machine, login) => ends(api.cancelSignIn(login)),
        sendAccountCode: (_org, _machine, login, box) => ends(api.sendSignInCode(login, box)),
        accountLogin: (_org, _machine, login) => ends(api.signInStatus(login)),
      },
    };
  }, [api, orgId, computer?.os, onError]);

  const lead = data.agents.length
    ? t("surface.view.connectAi.forAgents", { agents: data.agents.join(", ") })
    : t("surface.view.connectAi.lead");
  const plan = choice === "key" ? null : choice;
  const gate = plan ? gateOf(plan) : null;
  const panel = !plan ? (
    <KeyPanel
      draft={draft}
      onDraft={setDraft}
      locked={!data.canKey}
      refused={refused}
      saving={save.isPending}
      onSave={saveKey}
    />
  ) : (
    <Card as="section" className="ai-panel ai-panel--plan" aria-label={planTitle(t, plan)}>
      <PanelHead
        lead={<ProviderLogo id={planMark(plan)} size="sm" />}
        title={planTitle(t, plan)}
        sub={planTiers(t, plan)}
      />
      {computer && gate?.state === "ready" ? (
        <AddAccount
          key={plan}
          machineId={computer.machineId}
          kind={kindOf(plan)}
          computer={computer.name}
          {...(isPlanId(plan) ? { provider: plan } : {})}
          fresh
          onAdded={onDone}
        />
      ) : (
        gate?.state !== "loading" && (
          <SettingNote icon="alert">
            {gate && dimmedLine(t, gate, { edition, kind: kindOf(plan), computer: computer?.name ?? "" })}
          </SettingNote>
        )
      )}
    </Card>
  );
  return (
    <Said title={t("connectAi.title.any")} lead={lead}>
      <SignInHostContext.Provider value={host}>
        <AiPicker
          choice={choice}
          onPick={setChoice}
          busy={save.isPending}
          dims={(c) => gateDims(gateOf(c))}
          offSystem={(c) => planOffSystem(t, gateOf(c))}
          panel={panel}
          keySelect={
            data.canKey && (
              <ProviderKeySelect
                value={draft.provider}
                custom={false}
                disabled={save.isPending}
                onChange={(provider) => setDraft((d) => ({ ...d, provider }))}
              />
            )
          }
        />
      </SignInHostContext.Provider>
    </Said>
  );
}
