import { ToolRegistry } from "../../src/server/toolRegistry";
import { registerAllTools } from "../../src/server/registerAllTools";

/**
 * The tools declaring the `defaultsToSkeletonObservation` trait (#11825), derived from every
 * registered tool group. A hand-picked subset of groups hid `setUIState` and `siri`, which return
 * an observation without the trait (#19467). Callers must wrap their file in `isolateToolRegistry()`.
 */
export function skeletonDefaultActionTools(): ReadonlySet<string> {
  registerAllTools({ daemonMode: true, includeDoctor: true });
  return new Set(
    ToolRegistry.getEveryRegisteredTool()
      .filter((tool) => tool.defaultsToSkeletonObservation === true)
      .map((tool) => tool.name),
  );
}
