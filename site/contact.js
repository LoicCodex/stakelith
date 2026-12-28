// Prepares a message for GitHub. Nothing is sent from here: we open a page that is already filled in.
import { isSecret } from "./address.js";
import { t } from "./language.js";
import { choiceGroup } from "./tools.js";

const form = document.getElementById("message");
const { title, text } = form.elements;
const TOPICS = {
  bug: [t`Bug`, t`The rewards chart stays empty`, t`What I did:\n\nWhat I expected:\n\nWhat happened:`],
  idea: [t`Idea`, t`Track the JitoSOL token too`, t`Why it would be useful:`],
  question: [t`Question`, t`Why does my yield change?`, ""],
};
let topic = "bug";

function prepare(next) {
  topic = next;
  const templates = Object.values(TOPICS).map((s) => s[2]);
  title.placeholder = TOPICS[topic][1];
  // We never replace what the person wrote
  if (!text.value || templates.includes(text.value)) text.value = TOPICS[topic][2];
}

choiceGroup(document.getElementById("topics"), Object.entries(TOPICS).map(([key, [name]]) => [key, name]), topic, prepare);
prepare(topic);

form.addEventListener("submit", (e) => {
  e.preventDefault();
  const secret = isSecret(`${title.value}\n${text.value}`);
  document.getElementById("message-warning").textContent = secret
    ? t`Your message looks like a recovery phrase or a private key. Remove it: never give it to anyone.`
    : "";
  if (secret) return;
  const address = new URL(form.dataset.repo);
  address.pathname += "/issues/new";
  address.search = new URLSearchParams({ title: `[${TOPICS[topic][0]}] ${title.value}`, body: text.value });
  open(address, "_blank", "noopener");
});
