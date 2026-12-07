import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { DemoRole } from "@/lib/demo/data";
import { setDemoRole, useDemoRole } from "@/lib/demo/wallet";

const ROLES: { value: DemoRole; label: string }[] = [
  { value: "visitor", label: "Visitor" },
  { value: "follower", label: "Follower" },
  { value: "leader", label: "Leader" },
  { value: "admin", label: "Admin" },
];

/**
 * The demo build's banner, on every page and never dismissed: it says the data is illustrative,
 * and "View as" picks who is connected (none, the demo follower, the featured leader, the admin).
 */
export function DemoBanner() {
  const role = useDemoRole();
  return (
    <div role="region" aria-label="Demo" data-testid="demo-banner" className="border-b border-primary/30 bg-accent text-accent-foreground">
      <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-sm">
        <p className="min-w-0 flex-1 basis-56">
          <span className="font-semibold">Demo</span> · Illustrative data, not real trading results
        </p>
        <div className="flex flex-wrap items-center gap-2">
          <span id="demo-view-as" className="shrink-0">
            View as
          </span>
          <ToggleGroup
            value={[role]}
            onValueChange={(v) => v[0] && setDemoRole(v[0] as DemoRole)}
            aria-labelledby="demo-view-as"
            variant="outline"
            size="sm"
            spacing={0}
            className="bg-background text-foreground"
          >
            {ROLES.map((r) => (
              <ToggleGroupItem key={r.value} value={r.value} className="px-2" data-testid={`demo-view-${r.value}`}>
                {r.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </div>
      </div>
    </div>
  );
}
