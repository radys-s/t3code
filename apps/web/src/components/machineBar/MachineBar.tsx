import { useAtomValue } from "@effect/atom-react";
import { resolveProviderInstanceDisplayName } from "@t3tools/client-runtime/state/provider-instance-display";
import type { MachineStatus } from "@t3tools/contracts/machineStatus";
import type { ServerProvider } from "@t3tools/contracts/server";
import { type MachineLimit, recommendNextMachine } from "@t3tools/shared/machineCapacity";
import { collectLimitAccounts } from "@t3tools/shared/usageLimits";
import { useGT, plural, part } from "gt-react";

import { useNowMinute } from "../../hooks/useNowMinute";
import { cn } from "../../lib/utils";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { machineEnvironmentsAtom } from "../../state/machineStatus";
import { environmentPresentations } from "../../state/presentation";
import { providersIgnoringCheckedAtAtom } from "../../state/server";
import { describeAutoRoute } from "../chat/autoRoute";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import {
  type AccountUsage,
  subscriptionUsage,
  type MachineChip,
  machineChips,
} from "./machineBar.logic";

type Translate = ReturnType<typeof useGT>;

const GIB = 1024 ** 3;
const EMPTY_PROVIDERS: ReadonlyArray<ServerProvider> = [];

function gigabytes(bytes: number): string {
  return `${(bytes / GIB).toLocaleString(undefined, {
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
  })} GB`;
}

function dotClassName(chip: MachineChip): string {
  switch (chip.capacity?.level) {
    case "room":
      return "bg-success";
    case "full":
      return "bg-warning";
    case "pressure":
      return "bg-destructive";
    default:
      return "bg-muted-foreground/40";
  }
}

function limitLabel(limit: MachineLimit, gt: Translate): string {
  switch (limit) {
    case "cap":
      return gt`agent limit reached`;
    case "memory":
      return gt`memory reserve reached`;
    case "memoryPressure":
      return gt`memory pressure`;
    case "cpu":
      return gt`CPU busy`;
    case "io":
      return gt`disk busy`;
  }
}

function waitReason(limits: ReadonlyArray<MachineLimit>, gt: Translate): string {
  if (limits.length === 0) return gt`no data`;
  if (limits.every((limit) => limit === "cap" || limit === "memory")) return gt`all full`;
  return limits.map((limit) => limitLabel(limit, gt)).join(", ");
}

function percentClassName(percent: number | null): string | undefined {
  if (percent === null) return undefined;
  if (percent >= 100) return "text-destructive";
  return percent >= 90 ? "text-warning-foreground" : undefined;
}

function Percent({ value }: { readonly value: number | null }) {
  return (
    <span className={percentClassName(value)}>{value === null ? "–" : Math.round(value)}</span>
  );
}

function AccountChip({ account }: { readonly account: AccountUsage }) {
  const gt = useGT();
  const summary = gt`${{ account: account.name }}: ${{ session: account.session === null ? "–" : `${Math.round(account.session)}%` }} of the 5-hour window and ${{ weekly: account.weekly === null ? "–" : `${Math.round(account.weekly)}%` }} of the week used`;
  return (
    <Tooltip>
      <TooltipTrigger
        render={<span role="img" aria-label={summary} className="inline-flex gap-1" />}
      >
        <span className="font-medium text-foreground/80">{account.label}</span>
        <span>
          <Percent value={account.session} />
          <span aria-hidden>·</span>
          <Percent value={account.weekly} />
        </span>
      </TooltipTrigger>
      <TooltipPopup side="bottom">{summary}</TooltipPopup>
    </Tooltip>
  );
}

// Usage limits ride on provider status pushes, so only this strip re-renders on them.
function SubscriptionAccounts() {
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const accounts = subscriptionUsage(collectLimitAccounts(presentations));
  if (accounts.length === 0) return null;
  return (
    <div className="hidden shrink-0 items-center gap-2.5 tabular-nums lg:flex">
      {accounts.map((account) => (
        <AccountChip key={account.key} account={account} />
      ))}
    </div>
  );
}

function NextMachine({
  chips,
  now,
}: {
  readonly chips: ReadonlyArray<MachineChip>;
  readonly now: number;
}) {
  const gt = useGT();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const next = recommendNextMachine(chips.map((chip) => ({ id: chip.key, status: chip.status })));
  const nextChip = next.kind === "start" ? chips.find((chip) => chip.key === next.id) : undefined;
  const providers = nextChip
    ? (presentations.get(nextChip.environmentId)?.serverConfig?.providers ?? EMPTY_PROVIDERS)
    : EMPTY_PROVIDERS;
  const route = nextChip
    ? describeAutoRoute({ entries: deriveProviderInstanceEntries(providers), now })
    : null;
  return (
    <div className="ml-auto min-w-0 truncate">
      {nextChip
        ? route
          ? gt`Next → ${{ machine: nextChip.name }} · Auto: ${{ model: route.label }}`
          : gt`Next → ${{ machine: nextChip.name }}`
        : gt`Next → wait (${{ reason: waitReason(next.kind === "wait" ? next.limits : [], gt) }})`}
    </div>
  );
}

function DetailRow({ label, value }: { readonly label: string; readonly value: string }) {
  return (
    <>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="text-foreground tabular-nums">{value}</dd>
    </>
  );
}

function MachineDetails({
  chip,
  status,
}: {
  readonly chip: MachineChip;
  readonly status: MachineStatus;
}) {
  const gt = useGT();
  const providers = useAtomValue(providersIgnoringCheckedAtAtom(chip.environmentId));
  const capacity = chip.capacity;
  const providerName = (instanceId: string) => {
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    return provider ? resolveProviderInstanceDisplayName(provider) : instanceId;
  };
  const cpu = [
    status.load === null
      ? null
      : gt`load ${{ one: status.load[0].toFixed(2) }} · ${{ five: status.load[1].toFixed(2) }} · ${{ fifteen: status.load[2].toFixed(2) }} on ${{ cores: status.cores }} cores`,
    status.cpuUtilization === null
      ? null
      : gt`${{ percent: Math.round(status.cpuUtilization * 100) }}% busy`,
  ].filter((part) => part !== null);
  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <span className="font-medium text-foreground">{status.hostname}</span>
        {chip.environmentLabel !== status.hostname ? (
          <span className="truncate text-muted-foreground">{chip.environmentLabel}</span>
        ) : null}
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        <DetailRow label={gt`CPU`} value={cpu.join(" · ")} />
        <DetailRow
          label={gt`Memory`}
          value={gt`${{ available: gigabytes(status.memory.availableBytes) }} free of ${{ total: gigabytes(status.memory.totalBytes) }}`}
        />
        {status.swap !== null && status.swap.totalBytes > 0 ? (
          <DetailRow
            label={gt`Swap`}
            value={gt`${{ used: gigabytes(status.swap.usedBytes) }} used of ${{ total: gigabytes(status.swap.totalBytes) }}`}
          />
        ) : null}
        {status.disk !== null ? (
          <DetailRow
            label={gt`Disk`}
            value={gt`${{ free: gigabytes(status.disk.freeBytes) }} free of ${{ total: gigabytes(status.disk.totalBytes) }}`}
          />
        ) : null}
        {status.pressure !== null ? (
          // The averages the room gates read: 1 minute for CPU and memory, 10 s for IO.
          <DetailRow
            label={gt`Pressure`}
            value={gt`CPU ${{ cpu: status.pressure.cpu.avg60.toFixed(0) }}% · memory ${{ memory: status.pressure.memory.avg60.toFixed(0) }}% · IO ${{ io: status.pressure.io.avg10.toFixed(0) }}%`}
          />
        ) : null}
        {capacity !== null ? (
          <DetailRow
            label={gt`Room`}
            value={
              capacity.more > 0
                ? gt`${plural({ count: capacity.more }, { one: part`${{ count: capacity.more }} more agent`, other: part`${{ count: capacity.more }} more agents` })}`
                : limitLabel(capacity.limit, gt)
            }
          />
        ) : null}
        <DetailRow
          label={gt`Agent limit`}
          value={
            status.maxWorkingAgents === null
              ? gt`memory only`
              : gt`${{ working: status.working }} of ${{ limit: status.maxWorkingAgents }} working`
          }
        />
      </dl>
      {status.agents.length > 0 ? (
        <ul className="flex flex-col gap-1 border-t border-border/60 pt-2">
          {status.agents.map((agent) => (
            <li key={agent.threadId} className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  agent.state === "working" ? "bg-success" : "bg-muted-foreground/40",
                )}
              />
              <span className="min-w-0 flex-1 truncate text-foreground">{agent.title}</span>
              <span className="shrink-0 text-muted-foreground">
                {agent.state === "working" ? gt`working` : gt`open`}
                {agent.providerInstanceId === null
                  ? null
                  : ` · ${providerName(agent.providerInstanceId)}`}
              </span>
            </li>
          ))}
          {status.working + status.open > status.agents.length ? (
            <li className="text-muted-foreground">
              {gt`${plural({ count: status.working + status.open - status.agents.length }, { one: part`${{ count: status.working + status.open - status.agents.length }} more`, other: part`${{ count: status.working + status.open - status.agents.length }} more` })}`}
            </li>
          ) : null}
        </ul>
      ) : (
        <p className="border-t border-border/60 pt-2 text-muted-foreground">
          {gt`No agents are open.`}
        </p>
      )}
    </div>
  );
}

function MachineChipButton({ chip }: { readonly chip: MachineChip }) {
  const gt = useGT();
  const { status, capacity } = chip;
  const summary =
    status === null || capacity === null
      ? chip.loading
        ? gt`${{ machine: chip.name }}: waiting for data`
        : gt`${{ machine: chip.name }}: offline or no data`
      : gt`${{ machine: chip.name }}: ${{ working: status.working }} working, ${{ open: status.open }} open, ${{ free: gigabytes(status.memory.availableBytes) }} free, ${plural({ count: capacity.more }, { "=0": "no room for more agents", one: part`room for ${{ count: capacity.more }} more agent`, other: part`room for ${{ count: capacity.more }} more agents` })}`;
  return (
    <Popover>
      <PopoverTrigger
        openOnHover
        delay={200}
        closeDelay={120}
        render={
          <button
            type="button"
            aria-label={summary}
            className="inline-flex h-[18px] shrink-0 items-center gap-1.5 rounded-sm px-1 tabular-nums outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring data-popup-open:bg-accent"
          />
        }
      >
        <span className="font-medium text-foreground/80">{chip.name}</span>
        <span aria-hidden className={cn("size-1.5 shrink-0 rounded-full", dotClassName(chip))} />
        {status === null || capacity === null ? (
          chip.loading ? null : (
            <span>{gt`off`}</span>
          )
        ) : (
          <span>
            {status.maxWorkingAgents === null
              ? status.working
              : `${status.working}/${status.maxWorkingAgents}`}
            {` · ${gigabytes(status.memory.availableBytes)} · +${capacity.more}`}
          </span>
        )}
      </PopoverTrigger>
      <PopoverPopup side="bottom" align="start" padding="compact" width="lg">
        {status === null ? (
          <p className="text-xs text-muted-foreground">
            {chip.loading ? summary : gt`${{ machine: chip.name }} is offline or sent no data.`}
          </p>
        ) : (
          <MachineDetails chip={chip} status={status} />
        )}
      </PopoverPopup>
    </Popover>
  );
}

/** Fixed under the window's header row; the layout reserves `--machine-bar-height` for it. */
export function MachineBar() {
  const gt = useGT();
  const now = Date.parse(`${useNowMinute()}:00Z`);
  const chips = machineChips(useAtomValue(machineEnvironmentsAtom), now);
  return (
    <div
      aria-label={gt`Machines`}
      role="region"
      className="fixed inset-x-0 top-(--workspace-topbar-height) z-30 hidden h-(--machine-bar-height) items-center gap-4 overflow-hidden bg-background px-3 text-2xs text-muted-foreground md:flex"
      data-machine-bar
    >
      <div className="flex shrink-0 items-center gap-2">
        {chips.map((chip) => (
          <MachineChipButton key={chip.key} chip={chip} />
        ))}
      </div>
      <SubscriptionAccounts />
      <NextMachine chips={chips} now={now} />
    </div>
  );
}
