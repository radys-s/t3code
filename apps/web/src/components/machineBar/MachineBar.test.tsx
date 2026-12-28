import { RegistryContext } from "@effect/atom-react";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AtomRegistry from "effect/reactivity/AtomRegistry";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vite-plus/test";

import { machineEnvironmentsAtom } from "../../state/machineStatus";
import { environmentPresentations } from "../../state/presentation";
import { MachineBar } from "./MachineBar";

const NOW = Date.parse("2026-11-21T21:00:00.000Z");
const GiB = 1024 ** 3;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

function renderBar(reportedMinutesAgo: number, working: number): string {
  vi.stubEnv("TZ", "Europe/Prague");
  vi.useFakeTimers({ now: NOW });
  const registry = AtomRegistry.make({
    initialValues: [
      [environmentPresentations.presentationsWithProvidersAtom, new Map()],
      [
        machineEnvironmentsAtom,
        [
          {
            environmentId: EnvironmentId.make("hub"),
            label: "Hub",
            status: {
              hostname: "hub",
              platform: "linux",
              sampledAt: 0,
              cores: 4,
              load: null,
              cpuUtilization: null,
              memory: { totalBytes: 8 * GiB, availableBytes: 6 * GiB },
              swap: null,
              disk: null,
              pressure: null,
              working,
              open: 0,
              maxWorkingAgents: 2,
              agents: [],
            },
            receivedAt: NOW - reportedMinutesAgo * 60_000,
            loading: false,
          },
        ],
      ],
    ],
  });
  return renderToStaticMarkup(
    <RegistryContext.Provider value={registry}>
      <MachineBar />
    </RegistryContext.Provider>,
  );
}

it("shows a machine that went silent ten minutes ago as off east of UTC", () => {
  expect(renderBar(10, 1)).toContain('aria-label="Hub: offline or no data"');
});

it("tells screen readers how many more agents a machine has room for", () => {
  expect(renderBar(0, 1)).toContain(
    'aria-label="hub: 1 working, 0 open, 6.0 GB free, room for 1 more agent"',
  );
  expect(renderBar(0, 2)).toContain(
    'aria-label="hub: 2 working, 0 open, 6.0 GB free, no room for more agents"',
  );
});
