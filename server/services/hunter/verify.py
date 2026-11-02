"""The rewrite-level verifier (R12). Deterministic: no model judges a model.

The user picks how far Hunter may rewrite a master resume for a job:

- L0 - nothing: the output is the master's own bytes.
- L1 - select and reorder: every sentence is byte-identical to a master one.
- L2 - rephrase with citations: every bullet cites at least one master bullet
  of its own role or project (an uncited or foreign citation rejects the
  output). Any number, tool or technology, scope verb ("led", "architected")
  or sentence its sources do not support is flagged; a technology found only
  in the skills list is a `skill_placement` flag, because a skill the candidate
  has is not evidence of using it in this role.
- L3 - free rewrite: every claim the sources do not support is flagged
  `unverified`, and so is a sentence citing another role or project.

Above L1 a role or project repeating a bullet is rejected. Flags at L2 and L3
become unverified claims the user must tick before the package can be approved:
the user, not the model, makes each claim. At every level the immutable facts -
employers, titles, dates, degrees, institutions, certifications - must hash to
the master's fingerprint, or the output is rejected outright.
"""

import hashlib
import re
from collections import Counter
from dataclasses import asdict, dataclass, field
from typing import Iterable, Optional

from server.services.hunter.documents import ResumeStructure, immutable_fingerprint, iter_bullets

PASS, FLAGGED, REJECTED = "pass", "flagged", "rejected"

# Technologies and tools, lower-cased. Not exhaustive: CamelCase, dotted and
# digit-bearing tokens (PostgreSQL, Node.js, EC2) are caught by shape as well.
TECH_TERMS = frozenset("""
python java javascript typescript go golang rust c c++ c# ruby php scala kotlin swift objective-c r matlab
perl haskell elixir erlang clojure dart lua sql bash shell powershell html css sass less
react angular vue svelte next.js nuxt django flask fastapi spring rails laravel express node.js nestjs
.net asp.net tensorflow pytorch keras scikit-learn pandas numpy spark pyspark hadoop kafka airflow dbt
flink beam hive presto trino aws gcp azure kubernetes k8s docker terraform ansible puppet chef helm
jenkins circleci gitlab github argo istio envoy nginx apache linux unix lambda ec2 s3 rds dynamodb
cloudformation ecs eks fargate sqs sns kinesis redshift athena glue bigquery gke aks postgresql
postgres mysql mariadb sqlite oracle mongodb cassandra redis memcached elasticsearch opensearch neo4j
snowflake databricks clickhouse couchdb firestore supabase git jira confluence figma sketch tableau
looker grafana prometheus datadog splunk sentry pagerduty salesforce sap servicenow hubspot zendesk okta
auth0 graphql rest grpc websocket websockets oauth saml openid http tcp mqtt llm gpt bert transformers
langchain openai cuda opencv nlp mlops kubeflow mlflow sagemaker bedrock ios android flutter xamarin
webpack vite babel jest mocha cypress playwright selenium junit pytest tailwind bootstrap jquery redux
rxjs unity unreal blender rabbitmq celery zookeeper consul vault nomad heroku vercel netlify cloudflare
firebase stripe twilio
""".split())
# Common acronyms that are not technologies and would only add noise.
NOT_TECH = frozenset({
    "i", "a", "us", "uk", "eu", "ceo", "cto", "cfo", "vp", "hr", "q1", "q2", "q3", "q4",
    "e.g", "i.e", "etc", "u.s", "u.k", "vs",
})

# Bidirectional tech acronyms and synonym mappings for ATS alignment.
TECH_ALIASES = {
    "k8s": "kubernetes", "kubernetes": "k8s",
    "aws": "amazon web services",
    "gcp": "google cloud platform",
    "postgres": "postgresql", "postgresql": "postgres",
    "ts": "typescript", "typescript": "ts",
    "js": "javascript", "javascript": "js",
    "ci/cd": "continuous integration", "cicd": "ci/cd",
    "ml": "machine learning",
    "dl": "deep learning",
    "nlp": "natural language processing",
}

# Verbs that claim scope or ownership, by lemma.
SCOPE_VERBS = {
    "lead": ("lead", "leads", "led", "leading"),
    "manage": ("manage", "manages", "managed", "managing"),
    "own": ("own", "owns", "owned", "owning"),
    "direct": ("direct", "directs", "directed", "directing"),
    "head": ("head", "heads", "headed", "heading"),
    "supervise": ("supervise", "supervises", "supervised", "supervising"),
    "mentor": ("mentor", "mentors", "mentored", "mentoring"),
    "architect": ("architect", "architects", "architected", "architecting"),
    "found": ("found", "founded", "founding", "co-founded", "cofounded"),
    "launch": ("launch", "launches", "launched", "launching"),
    "spearhead": ("spearhead", "spearheads", "spearheaded", "spearheading"),
    "oversee": ("oversee", "oversees", "oversaw", "overseen", "overseeing"),
    "build": ("build", "builds", "built", "building"),
    "design": ("design", "designs", "designed", "designing"),
    "create": ("create", "creates", "created", "creating"),
    "establish": ("establish", "establishes", "established", "establishing"),
    "scale": ("scale", "scales", "scaled", "scaling"),
    "grow": ("grow", "grows", "grew", "grown", "growing"),
    "drive": ("drive", "drives", "drove", "driven", "driving"),
    "deliver": ("deliver", "delivers", "delivered", "delivering"),
    "hire": ("hire", "hires", "hired", "hiring", "recruit", "recruited"),
    "pioneer": ("pioneer", "pioneered", "pioneering"),
    "orchestrate": ("orchestrate", "orchestrated", "orchestrating"),
    "negotiate": ("negotiate", "negotiated", "negotiating"),
}
_VERB_LEMMA = {form: lemma for lemma, forms in SCOPE_VERBS.items() for form in forms}

_NUMBER = re.compile(r"(?<![\w.])[$€£]?\d[\d,]*(?:\.\d+)?(?:\s?(?:%|percent|[kKmMbB]\b|x\b|\+))?")
_TOKEN = re.compile(r"[A-Za-z][A-Za-z0-9.+#/-]*[A-Za-z0-9+#]|[A-Za-z]")
_SENTENCE = re.compile(r"(?<=[.!?])\s+")
# Below this share of a sentence's content words found in its sources, an L3
# sentence is a claim the sources do not support.
SUPPORT_THRESHOLD = 0.6
_WORD_SUFFIXES = ("ing", "es", "ed", "s")
STOPWORDS = frozenset("""
a an the and or of to in on for with by at from as into via per over under across within using used use
that this these those is are was were be been being it its their our my your his her we i you they
""".split())


@dataclass
class Flag:
    bullet_id: str
    kind: str
    token: str


@dataclass
class Claim:
    id: str
    bullet_id: str
    text: str
    reason: str


@dataclass
class VerificationResult:
    level: int
    status: str = PASS
    violations: list[str] = field(default_factory=list)
    flags: list[Flag] = field(default_factory=list)
    claims: list[Claim] = field(default_factory=list)

    def reject(self, violation: str) -> None:
        self.status = REJECTED
        self.violations.append(violation)

    def to_json(self) -> dict:
        return asdict(self)


def split_sentences(text: str) -> list[str]:
    return [part for part in _SENTENCE.split(text.strip()) if part]


def numbers_in(text: str) -> set[str]:
    return {re.sub(r"[^\d.]", "", match).strip(".") for match in _NUMBER.findall(text)} - {""}


def technologies_in(text: str) -> set[str]:
    found = set()
    for token in _TOKEN.findall(text):
        lowered = token.lower().rstrip(".")
        if lowered in NOT_TECH:
            continue
        shaped = (
            any(ch.isdigit() for ch in token[1:])
            or any(ch in "+#" for ch in token)
            or ("." in token.strip(".") and not token.endswith("."))
            or any(ch.isupper() for ch in token[1:])
        )
        if lowered in TECH_TERMS or (shaped and len(token) > 1):
            found.add(lowered)
    return found


def scope_verbs_in(text: str) -> set[str]:
    return {_VERB_LEMMA[word] for word in re.findall(r"[a-z-]+", text.lower()) if word in _VERB_LEMMA}


def _stem(word: str) -> str:
    """`word` without its ending, so "migrated" supports "migrating" and
    "caches" supports "cache". Deliberately light: a rewrite is held to its
    sources, not to their exact inflection."""
    if not word.endswith("ss"):
        for suffix in _WORD_SUFFIXES:
            if word.endswith(suffix) and len(word) - len(suffix) >= 3:
                word = word[: -len(suffix)]
                break
    return word[:-1] if word.endswith("e") and len(word) > 3 else word


def _content_words(text: str) -> set[str]:
    words = (word.rstrip(".-") for word in re.findall(r"[a-z0-9][a-z0-9+#.-]*", text.lower()))
    return {_stem(word) for word in words if word and word not in STOPWORDS}


def _with_aliases(terms: set[str]) -> set[str]:
    """`terms` plus each one's `TECH_ALIASES` form and that form's words."""
    expanded = set(terms)
    for term in terms:
        if term in TECH_ALIASES:
            expanded.add(TECH_ALIASES[term])
            expanded.update(TECH_ALIASES[term].split())
    return expanded


def _named_in(technology: str, known: set[str]) -> bool:
    return technology in known or TECH_ALIASES.get(technology) in known


def _known_terms(text: str) -> set[str]:
    return _with_aliases(technologies_in(text) | set(text.lower().split()))


def _duplicate_key(text: str) -> str:
    return " ".join(text.lower().split()).rstrip(".,;:!?")


def claim_id(bullet_id: str, sentence: str) -> str:
    return "claim-" + hashlib.sha256(f"{bullet_id}|{sentence}".encode("utf-8")).hexdigest()[:16]


def _master_bullets(master: ResumeStructure) -> dict[str, str]:
    return {bullet.id: bullet.text for _, bullet in iter_bullets(master)}


def verify_bytes(master_bytes: bytes, output_bytes: bytes) -> VerificationResult:
    """L0: the output is the master, byte for byte."""
    result = VerificationResult(level=0)
    if master_bytes != output_bytes:
        result.reject("output_bytes_differ_from_master")
    return result


def verify(
    master: ResumeStructure,
    output: ResumeStructure,
    level: int,
    *,
    skills_inventory: Iterable[str] = (),
    master_fingerprint: Optional[str] = None,
) -> VerificationResult:
    """Verify a structured tailored resume against its master, at L1 to L3."""
    if level not in (1, 2, 3):
        raise ValueError("structured verification is for levels 1-3; L0 compares bytes")
    result = VerificationResult(level=level)
    expected = master_fingerprint or immutable_fingerprint(master)
    if immutable_fingerprint(output) != expected:
        result.reject("immutable_fingerprint_mismatch")
        return result

    sources = _master_bullets(master)
    if level == 1:
        master_sentences = {sentence for text in sources.values() for sentence in split_sentences(text)}
        for _, bullet in iter_bullets(output):
            for sentence in split_sentences(bullet.text):
                if sentence not in master_sentences:
                    result.reject(f"sentence_not_in_master:{bullet.id}")
        return result

    skills = _known_terms(" ".join(list(skills_inventory) + list(master.skills)))
    home = {bullet.id: section for section, bullet in iter_bullets(master)}
    in_master = Counter(_duplicate_key(bullet.text) for section, bullet in iter_bullets(master) if section != "summary")
    in_output: Counter = Counter()
    for section, bullet in iter_bullets(output):
        if section != "summary":
            key = _duplicate_key(bullet.text)
            in_output[key] += 1
            if in_output[key] > max(1, in_master[key]):
                result.reject(f"duplicate_bullet:{bullet.id}")
        # A master bullet carried over unchanged cites itself.
        implicit = [bullet.id] if not bullet.sources and sources.get(bullet.id) == bullet.text else []
        cited = [source for source in (bullet.sources or implicit) if source in sources]
        if bullet.sources and len(cited) != len(bullet.sources):
            result.reject(f"unknown_source:{bullet.id}")
        if not cited:
            if level == 2:
                result.reject(f"missing_source:{bullet.id}")
            else:
                for sentence in split_sentences(bullet.text):
                    result.claims.append(Claim(claim_id(bullet.id, sentence), bullet.id, sentence, "no_source"))
            continue

        foreign = section != "summary" and any(home[source] != section for source in cited)
        if foreign and level == 2:
            result.reject(f"cross_section_source:{bullet.id}")

        source_text = " ".join(sources[source] for source in cited)
        source_terms = _known_terms(source_text)
        new_numbers = numbers_in(bullet.text) - numbers_in(source_text)
        new_tech = {t for t in technologies_in(bullet.text) if not _named_in(t, source_terms)}
        skill_only = {t for t in new_tech if _named_in(t, skills)}
        new_verbs = scope_verbs_in(bullet.text) - scope_verbs_in(source_text)
        for kind, tokens in (
            ("number", new_numbers),
            ("technology", new_tech - skill_only),
            ("skill_placement", skill_only),
            ("scope_verb", new_verbs),
        ):
            result.flags += [Flag(bullet.id, kind, token) for token in sorted(tokens)]

        source_words = _content_words(" ".join(source_terms))
        for sentence in split_sentences(bullet.text):
            reasons = []
            if any(_mentions(sentence, flag) for flag in result.flags if flag.bullet_id == bullet.id):
                reasons.append("new_" + "_".join(sorted({
                    flag.kind for flag in result.flags if flag.bullet_id == bullet.id and _mentions(sentence, flag)
                })))
            words = _content_words(sentence)
            if words and len(words & source_words) / len(words) < SUPPORT_THRESHOLD:
                reasons.append("not_in_source")
            if foreign:
                reasons.append("cross_section_source")
            if reasons:
                result.claims.append(Claim(claim_id(bullet.id, sentence), bullet.id, sentence, ";".join(reasons)))

    if result.status != REJECTED and (result.flags or result.claims):
        result.status = FLAGGED
    return result


def _mentions(sentence: str, flag: Flag) -> bool:
    lowered = sentence.lower()
    if flag.kind == "number":
        return flag.token in numbers_in(sentence)
    if flag.kind == "scope_verb":
        return flag.token in scope_verbs_in(sentence)
    return flag.token in lowered
