import { Crust } from "@crustjs/core";
import { help, version } from "@crustjs/extensions";

import Doctor from "@localtree/cli/commands/doctor";
import Exec from "@localtree/cli/commands/exec";
import Init from "@localtree/cli/commands/init";
import List from "@localtree/cli/commands/list";
import Logs from "@localtree/cli/commands/logs";
import Prune from "@localtree/cli/commands/prune";
import Run from "@localtree/cli/commands/run";
import Skills from "@localtree/cli/commands/skills";
import Start from "@localtree/cli/commands/start";
import Status from "@localtree/cli/commands/status";
import Stop from "@localtree/cli/commands/stop";

import Metadata from "../../../package.json" with { type: "json" };

export const App = new Crust(Metadata.name, {
  description: Metadata.description,
  sections: [
    {
      body: "Arguments after exec are passed directly to the child command.",
      title: "Command Help",
    },
    { body: Metadata.homepage, title: "Documentation" },
  ],
  version: Metadata.version,
})
  .extend(version(), help())
  .add(Init, Start, Stop, Status, List, Logs, Prune, Run, Exec, Doctor, Skills);
