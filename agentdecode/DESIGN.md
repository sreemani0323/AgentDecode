# AgentDecode design rationale

Every visual decision here exists for a reason tied to who uses AgentDecode and what state they're in when they do. If a choice can't be traced back to this document, it shouldn't ship.

## Who we design for

**Engineers putting LLM agents into production.** Typically one to ten people at a startup. They meet AgentDecode in two very different moments:

1. **Evaluating (landing page, docs).** They're skeptical, they've seen many AI tools, and they decide within about 10–20 seconds whether to keep reading. They want to know what it does, whether it works with their stack, how long setup takes, what happens to their data, and whether it's real. Nielsen's four trust factors apply directly: design quality, up-front disclosure, comprehensive and current content, and connection to the rest of the web.
2. **Debugging (dashboard).** A customer has complained, or an alert fired. They're under pressure and scanning, not reading. They want to know what's broken, how many users it hits, where in the run it happens, and what to change.

Both moments reward the same thing: **calm, precise, honest.** The product's personality is a flight recorder. It isn't exciting; it is the thing you trust to tell you what actually happened.

## Color: only anomalies are loud

Pre-attentive processing means people see a differently colored item in a field of gray before they read anything. We spend that on one thing only: **problems AgentDecode found.** Healthy is the default state, so healthy runs get no color at all.

| Token | Light | Dark | Purpose, and why |
| --- | --- | --- | --- |
| `recorder` | `#FF5F15` fill, `#B23F06` text | `#FF6A26` fill, `#FF9A66` text | **Something AgentDecode found:** a failed run, a loop, an empty answer, an open issue. Flight recorders are painted international orange so they can be found in wreckage; ours marks the failure in a run. It is never used for buttons, links or decoration, so it keeps its meaning. Fills carry ink text (5.8:1), not white (3.0:1). |
| `ink` | `#16181D` | `#ECEDEF` | Text and the **primary button.** The main action is black, not orange, because orange means "problem". A brand-colored CTA would train people to ignore the signal. |
| `muted` / `faint` | `#555B66` / `#666C76` | `#A2A7B0` / `#868C96` | Secondary text and metadata. Both pass WCAG AA (4.5:1) on every surface. Nothing important is ever faint. |
| `canvas` / `surface` / `sunk` / `line` | `#F4F5F7` / `#FFF` / `#ECEEF1` / `#DCDFE4` | `#121418` / `#191C21` / `#0E1013` / `#2A2E35` | Neutral cool grays with no warm tint, the color of instruments, not paper. Light is the default (most daytime work, highest legibility for long error text); dark follows the OS setting. |
| `focus` | `#1F5EFF` | `#7AA2FF` | Keyboard focus and links in prose. Blue is the web's learned "interactive" convention, and it never collides with orange. |
| `danger` | `#B42318` | `#F97066` | **Only for destroying the user's things** (delete project, revoke key, remove member). Red means "you are about to lose something", which is a different message from "your agent broke", so it gets its own hue. |
| `ok` | `#1A7A47` | `#4CC38A` | Used in exactly two moments: **connection confirmed** (first trace arrived) and **issue resolved**. Rare green feels like a reward; constant green would be noise. |

Rules:

- Color never carries meaning alone. Every colored state also has a text label or a shape, for color-blind users and screenshots in grayscale.
- Span kinds (LLM, tool, retrieval…) are told apart by a short text label, not six hues. The waterfall is graphite, and the only colored bar is the one that failed.
- No gradients, no glows, no decorative color.

## Type: one hyperlegible family

**Atkinson Hyperlegible Next** for all text, and **Atkinson Hyperlegible Mono** for machine text.

The Braille Institute designed Atkinson so that letters people commonly confuse look different: `I l 1`, `O 0`, `rn m`. Our users copy trace IDs and API keys (`adk_lI1O0…`), and read stack traces and model names at speed while stressed. Disambiguation is a functional requirement, not a style. It also reads as a deliberate, uncommon choice next to the usual developer-tool fonts.

- **One family, two widths.** The mono is only for things a person would copy, paste or compare character by character: IDs, keys, code, payloads, endpoints. It is never used for labels or numbers in tables.
- **Numbers use tabular figures** (`font-variant-numeric: tabular-nums`), so columns of durations and costs line up and can be compared at a glance.
- **Scale** (1.25 ratio): 12 / 14 / 15 (app body) / 17 (marketing body) / 20 / 25 / 32 / 44 / 56. Weights: 400 body, 600 labels and headings, 750 for the landing headline. No italics for emphasis, no all-caps labels, no letter-spaced eyebrows.
- **Measure:** prose stays at 60–75 characters per line.

## Layout and controls

- **One primary button per view.** Black fill. Secondary buttons are outlined; tertiary actions are plain text. Hierarchy tells people what to do next without reading every label.
- **Placement follows the reading path.** Page actions go top-right on the title line, where the eye lands after reading the title. Form submit buttons sit left-aligned under the last field, on the same line the eye has been following.
- **Labels say what happens:** "Create API key", "Resolve issue", "Delete project". Never "Submit" or "OK". The toast or status after an action repeats the verb ("Issue resolved").
- **Destructive actions** use a dialog that names the exact thing and its consequence ("Delete *Support agent*? 1,204 runs and 12 issues are deleted. This can't be undone.") and a red button that repeats the verb. Reversible actions (resolve, ignore) don't ask first; they offer **Undo**, because confirmation dialogs get clicked through out of habit.
- **Tables over cards** for anything people compare. Cards are only for things that are genuinely separate objects.

## Timing, notifications and interruptions

Based on Nielsen's response-time limits (0.1 s feels instant, 1 s keeps the flow of thought, 10 s is the limit of attention):

- **Under 0.1 s:** every press shows a visible pressed or pending state immediately.
- **Over 1 s:** the button shows what is happening in words ("Creating key…"), and pages show a skeleton of their real layout, never a blank screen or a spinner in the middle of nowhere.
- **Over 10 s:** show progress and what's going on (for example, loading example data reports its steps).
- **Toasts** are only for confirming something the user just did, which is non-critical by definition. They appear bottom-left, away from the primary actions top-right. They stay for 5 s plus about 30 ms per word, pause while hovered or focused, and are announced to screen readers (`aria-live="polite"`). A toast with Undo stays for 8 s.
- **Errors are never toasts.** They appear inline next to the thing that failed and stay until fixed, because a message that disappears can be missed.
- **No unsolicited interruptions:** no newsletter pop-ups, chat bubbles, exit-intent modals or "rate us" prompts, and no cookie banner (we set one strictly necessary session cookie and no trackers). Modals open only in response to a user action.
- **Live data doesn't move under the cursor.** New runs show a "3 new runs" bar the user can click, instead of inserting rows while someone is about to click one.
- **Motion** only explains change: something opening, appearing or being confirmed. The landing page has one replay animation, and it respects `prefers-reduced-motion`.

## Honesty is a design element

- No invented metrics, logos, testimonials or user counts. If we don't have them, the page doesn't pretend.
- Example data is always labeled as example data, lives in its own clearly named project, and can be deleted in one click.
- The landing page says what AgentDecode does **not** do yet. Up-front disclosure is one of the four trust factors, and engineers trust a tool more when its limits are stated.
- Every security claim on the site can be checked in the open-source code, and links to where.
