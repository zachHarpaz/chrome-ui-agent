const form = document.querySelector("#optionsForm");
const apiKeyInput = document.querySelector("#apiKey");
const modelInput = document.querySelector("#model");
const maxStepsInput = document.querySelector("#maxSteps");
const reasoningSelect = document.querySelector("#reasoning");
const saveStatus = document.querySelector("#saveStatus");

const DEFAULTS = { apiKey: "", model: "gpt-4.1-mini", maxSteps: 6, reasoning: "auto" };

chrome.storage.sync.get(DEFAULTS, (settings) => {
  apiKeyInput.value = settings.apiKey;
  modelInput.value = settings.model;
  maxStepsInput.value = settings.maxSteps;
  reasoningSelect.value = settings.reasoning;
});

form.addEventListener("submit", async (event) => {
  event.preventDefault();

  const maxSteps = Math.max(2, Math.min(10, Number(maxStepsInput.value) || DEFAULTS.maxSteps));

  await chrome.storage.sync.set({
    apiKey: apiKeyInput.value.trim(),
    model: modelInput.value.trim() || DEFAULTS.model,
    maxSteps,
    reasoning: reasoningSelect.value || DEFAULTS.reasoning
  });

  saveStatus.textContent = "Settings saved.";
  setTimeout(() => { saveStatus.textContent = ""; }, 1800);
});
