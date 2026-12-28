# Posture Training Intake Agent

Developer site for the intake agent behind Kinetiq AI: an overview, a live playground with a step-by-step trace, eval results and the architecture.

- The agent's API runs on the product site ([posture-mobility](https://github.com/ac123000/posture-mobility)). This site calls it; no API keys live here.
- `src/lib/coach` is a copy of the agent's browser-side code from posture-mobility. Change both together.
- Eval results visitors see first come from `src/pages/latestRun.json`. Rerun on `/evals`, download the JSON, and commit it here.

## Run locally

```
npm install
npm run dev
```

Set `VITE_AGENT_URL` (see `.env.example`) if the agent lives somewhere else.
