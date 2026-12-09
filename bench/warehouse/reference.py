"""Prints the reference WarehouseEnv's episodes as JSON: {"<seed>": {"events": [...], "truth": [...]}}.

Usage: python3 -I bench/warehouse/reference.py <warehouse_env.py> <n_shelves> <horizon> <seed>...

<warehouse_env.py> is data/warehouse_env.py of ASSERT-KTH/replication-structured-state-extraction at
6e88769. Its imports of agentknit and sse_agent are stubbed; WarehouseEnv uses neither.
"""

import importlib.util
import json
import re
import sys
import types

path, n_shelves, horizon, *seeds = sys.argv[1:]
for name in ("agentknit", "sse_agent"):
    stub = types.ModuleType(name)
    stub.Mode = stub.StepRecord = stub.run_episode = None
    sys.modules[name] = stub
spec = importlib.util.spec_from_file_location("warehouse_env", path)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)

episodes = {}
for seed in seeds:
    env = module.WarehouseEnv(int(n_shelves), int(horizon), seed=int(seed))
    observations = [env.initial_observation()]
    for t in range(int(horizon)):
        observation, done = env.step_fn(t, {}, {})
        if done:
            break
        observations.append(observation)
    events = [re.match(r"Event #\d+: (.*)", o).group(1) for o in observations]
    episodes[seed] = {"events": events, "truth": env.gt_log}
print(json.dumps(episodes, separators=(",", ":")))
