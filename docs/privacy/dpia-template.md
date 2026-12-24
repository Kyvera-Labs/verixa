# Data Protection Impact Assessment (DPIA) template

A DPIA is the written record that someone looked at a processing activity
_before_ it went live, asked what could go wrong for the people whose data it
touches, and decided what to do about it. GDPR Article 35 requires one when
processing is likely to result in a high risk to individuals. This page is the
template; [the worked example](./dpia-identity-verification.md) shows it filled
in for Verixa's identity-verification workflow, and is the thing to copy when
the template's wording feels abstract.

> This is engineering guidance for people building on Verixa, not legal advice.
> Whether a DPIA is mandatory, and which legal basis applies, depends on your
> jurisdiction and your deployment. Have your data protection officer or counsel
> confirm both.

## When to conduct one

Run a DPIA when a change introduces or materially alters processing that meets
any of the following. Two or more is a strong signal; one is enough if it is the
third.

1. **Special-category or highly personal data**: biometrics used to identify a
   person, government identifiers, health, children's data.
2. **Evaluation or decisions with significant effect**: approving or rejecting a
   person's identity claim, scoring, eligibility.
3. **Systematic monitoring or large-scale processing** of people who cannot
   reasonably opt out.
4. **Matching or combining datasets** from different contexts, or sharing data
   with a third-party processor.
5. **A vulnerable data subject** or a power imbalance between subject and
   operator.

In this repository the practical trigger is the
[data classification registry](./data-classification.md): a new model or field
classified `restricted` that carries personal data, or any change to who can
read one, should prompt the question "does this need a DPIA, or an update to the
existing one?" A privacy-by-design review gate (roadmap Issue 476, not yet merged at the time
of writing) is intended to ask that question at review time, not after release.

**Why not require one for every change?** A DPIA nobody can finish in an
afternoon is a DPIA nobody writes. If every change needs one, they become
boilerplate and the genuinely high-risk ones get the same skim as the rest.
Reserving them for high-risk processing is also what the regulation intends.
The cost of that choice is that someone has to make the call, which is why the
trigger list above is explicit.

## How to use this template

Copy the sections below into a new file named
`docs/privacy/dpia-<processing-activity>.md`. Delete the guidance in italics as
you fill each section in; keep the headings, so reviewers know where to look.
Write for a reader who has not seen the code: a DPO, an auditor, a regulator.

**Reference the system, do not describe it from memory.** Every claim about a
control ("access is tenant-scoped", "records are deleted after N days") should
link to the code or test that makes it true. A DPIA that asserts controls the
code does not have is worse than none, because it is read as assurance. If a
control is _planned_ or is the _deployer's_ responsibility, say so in those
words and carry it into the risk table as unmitigated until it exists.

## 1. Summary

_One paragraph: what the processing does, for whom, and the overall conclusion
(proceed, proceed with conditions, do not proceed). A reader who stops here
should still know the outcome._

| Field            | Value                                                    |
| ---------------- | -------------------------------------------------------- |
| Processing       | _Name of the activity_                                   |
| Owner            | _Accountable role, not a person's name_                  |
| Assessed version | _Commit or release this assessment describes_            |
| Date             | _Date completed_                                         |
| Next review      | _Date, or the change that should trigger an earlier one_ |

## 2. Description of the processing

_Systematically describe the processing so a reader can check the rest of the
document against it._

- **Purpose.** What the processing is for. One purpose per DPIA; if you find
  yourself writing "and also", it is probably two activities.
- **Data subjects.** Whose data this is.
- **Data items.** Every category of personal data, with its classification from
  the registry. Link the model, not a paraphrase.
- **Data flow.** Where the data enters, where it is stored, who or what reads
  it, and where it leaves. A numbered list or diagram is better than prose;
  mark each trust boundary it crosses.
- **Recipients and processors.** Internal roles and third parties that receive
  the data.
- **Retention.** How long each category is kept, what triggers the clock, and
  what happens at expiry.
- **Legal basis.** The Article 6 basis, and the Article 9 condition if special
  category data is involved. State it as an assumption if the operator chooses
  it.

## 3. Necessity and proportionality

_Why this processing, at this scale, is justified._ This is the section most
often skipped and most often asked about.

- **Is the purpose legitimate and specific?**
- **Is each data item needed?** For every item in section 2, answer why the
  purpose cannot be met without it. An item with no answer is a candidate for
  removal, not for an apology.
- **Is there a less intrusive way?** Name the alternatives you considered and
  why you rejected them. "We did not consider alternatives" is a finding.
- **Is the data kept no longer than necessary?**
- **How are data subjects informed, and how do they exercise their rights?**
  Link the access, portability, erasure and consent mechanisms that exist.
- **Are processors bound and international transfers covered?**

## 4. Risk assessment

_Risks to the **people whose data it is**, not risks to the organisation.
"Reputational damage to us" belongs in a different document._

For each risk, record:

| Column          | Meaning                                                                                     |
| --------------- | ------------------------------------------------------------------------------------------- |
| ID              | Stable identifier (`R1`, `R2`) so mitigations and sign-off can refer to it                  |
| Risk            | What could happen, to whom, and how it harms them                                           |
| Likelihood      | `remote`, `possible` or `probable`, **before** mitigation                                   |
| Severity        | `minimal`, `significant` or `severe`, **before** mitigation, judged by impact on the person |
| Inherent rating | Likelihood combined with severity: `low`, `medium` or `high`                                |

Consider at least: unauthorised access or disclosure; unwanted modification
(including of a decision about the person); loss or unavailability; excessive
collection or retention; use beyond the stated purpose; inability to honour a
data-subject right; and re-identification from supposedly reduced data.

**Rate severity by harm to the individual.** A leaked identity document is
severe because it enables fraud against the person for years, regardless of how
unlikely the leak is. Rating by likelihood alone is how high-harm, low-probability
risks get waved through.

## 5. Mitigations and residual risk

_For each risk, the measures that reduce it, and what is left._

| Column                  | Meaning                                                                                                        |
| ----------------------- | -------------------------------------------------------------------------------------------------------------- |
| Risk ID                 | Which risk this answers                                                                                        |
| Control                 | The measure, linked to code, a test, a migration or a runbook                                                  |
| Status                  | `implemented` (in this repository, with a link), `deployer` (the operator must provide it), or `planned`       |
| Residual rating         | Rating **after** the controls with status `implemented`; `deployer` and `planned` controls do not lower it yet |
| Accepted by / follow-up | Who accepts the residual risk, or the issue that will reduce it                                                |

**Why only `implemented` controls lower the rating.** A control the operator is
supposed to supply is a real control, but this document cannot verify it, and a
risk score that quietly assumes it is a score nobody can check. Counting only
what is demonstrable keeps the table honest and turns each `deployer` row into a
deployment checklist item.

If a residual risk is `high` and cannot be reduced, Article 36 requires prior
consultation with the supervisory authority before processing begins.

## 6. Consultation

_Who was asked and what they said: the DPO, security, the people who run the
system, and, where practical, representatives of the data subjects. If a group
was not consulted, say so and why._

## 7. Sign-off

| Role                    | Decision                                      | Date   |
| ----------------------- | --------------------------------------------- | ------ |
| Processing owner        | _Measures approved / not approved_            | _Date_ |
| Data protection officer | _Advice given; processing may proceed or not_ | _Date_ |
| Residual-risk acceptor  | _Residual risk accepted / escalated_          | _Date_ |

The person who accepts residual risk should be able to say no. If the acceptor
is also the person who wrote the processing, the sign-off is a formality.

## 8. Review

State what will trigger a re-assessment before the scheduled date: a new data
item, a new recipient or processor, a change of purpose, a security incident, or
a change to a control this DPIA relies on. A DPIA is a living record of a
system that changes; one that is only read at launch describes a system that no
longer exists.

## Decisions behind this template

**Residual risk is computed from implemented controls only.** Covered above; the
alternative, letting authors score the risk "as intended", was rejected because
it makes the table unfalsifiable.

**Necessity is its own section, separate from risk.** Many templates fold it into
risk. We keep it apart because they answer different questions: risk asks "how
bad could this get", necessity asks "should we be doing it at all". A processing
activity can be perfectly safe and still collect more than it needs.

**The template links to code instead of describing it.** A prose description of
a control drifts the day the code changes. A link to the test that proves the
control fails the day it stops being true, which is when a reviewer needs to
know.

**Related:** [data classification](./data-classification.md),
[retention policies](./retention-policies.md), [data export](./data-export.md),
[erasure workflow](./erasure.md).
