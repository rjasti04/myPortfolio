"""Unit tests for Hunter Domain Bridge Strategy & Multi-Channel Outreach Generation."""

import pytest
from server.services.hunter.documents import ResumeStructure
from server.services.hunter import tailor


def test_common_rules_contains_structural_parallel_rule():
    """R5: _COMMON_RULES must include the Structural Parallel Rule for cross-industry mapping."""
    assert "STRUCTURAL PARALLEL RULE" in tailor._COMMON_RULES
    assert "Domain Bridge Strategy" in tailor._COMMON_RULES


def test_blueprint_prompt_contains_domain_bridge_and_anchors():
    """R5: BLUEPRINT_PROMPT must instruct model on Domain Bridge Strategy and narrative anchors."""
    assert "Domain Bridge Strategy" in tailor.BLUEPRINT_PROMPT
    assert "CANDIDATE DOMAIN BRIDGE NARRATIVE ANCHORS" in tailor.BLUEPRINT_PROMPT


@pytest.mark.asyncio
async def test_create_blueprint_injects_narrative_anchors():
    """R6: create_blueprint injects narrative_anchors into the user prompt when provided."""
    prompts = []

    async def mock_call(system, prompt, temperature=0.3):
        prompts.append((system, prompt))
        return {
            "target_title": "Lead Distributed Systems Engineer",
            "hero_roles": ["r1"],
            "executive_summary": [{"text": "Engineered real-time pipelines.", "sources": ["b1"]}],
            "role_strategies": [],
        }

    master = ResumeStructure(basics={"name": "Rajeev Jasti", "title": "Principal Data Engineer"})
    anchors = [
        {
            "domain_trigger": "scale_realtime",
            "pain_point": "High throughput real-time streaming",
            "proof_points": "Handled 200,000 executions/min at sub-100ms latency.",
        }
    ]
    blueprint = await tailor.create_blueprint(
        mock_call, master, {"target_title": "Staff Engineer"}, 2, ["Python", "AWS"], narrative_anchors=anchors
    )
    assert blueprint["target_title"] == "Lead Distributed Systems Engineer"
    assert len(prompts) == 1
    system, user = prompts[0]
    assert "CANDIDATE DOMAIN BRIDGE NARRATIVE ANCHORS" in user
    assert "scale_realtime" in user
    assert "200,000 executions/min" in user


def test_validate_outreach_drafts_enforces_character_and_banned_words_limits():
    """R8: Application Note is strictly <= 400 chars, banned AI words are sanitized."""
    raw = {
        "application_note": (
            "I spearheaded an enterprise distributed streaming platform that revolutionized inventory forecasting. "
            "Our team seamlessly processed 200,000 records per minute with sub-100ms response times. "
            "This architectural paradigm aligns directly with your high-throughput real-time streaming infrastructure. "
            "I would love to discuss how my background in distributed systems can accelerate your core roadmap."
        ),
        "linkedin_dm": (
            "Hi Sarah, I saw your team is scaling its real-time event infrastructure. In my current role as "
            "Principal Data Engineer, I built our real-time pricing API handling 150k executions/min under 100ms latency. "
            "Given your focus on distributed scale, I would value a brief conversation. Open to a 10-minute chat next week?"
        ),
        "cold_email": {
            "subject": "Distributed Systems & Real-Time Scale at Nicholas & Co",
            "body": (
                "Hi Alex,\n\nI noticed your team is replacing vendor platforms with proprietary in-house systems. "
                "At Nicholas & Co, I led 2 engineers to build our internal PriceIQ engine from scratch, replacing vendor lock-in.\n\n"
                "Three areas of structural alignment:\n"
                "- Built pricing API scaling to 200k exec/min at <100ms latency.\n"
                "- Replaced third-party pricing vendors with in-house Python/FastAPI microservices.\n"
                "- Unified customer master data using Zoho MDM and reverse-ETL triggers.\n\n"
                "Would you be open to a 10-minute chat next Tuesday?"
            ),
            "bullets": [
                "Built pricing API scaling to 200k exec/min at <100ms latency.",
                "Replaced third-party pricing vendors with in-house Python/FastAPI microservices.",
                "Unified customer master data using Zoho MDM and reverse-ETL triggers.",
            ],
        },
    }
    master = ResumeStructure(basics={"name": "Rajeev Jasti", "title": "Principal Data Engineer"})
    validated = tailor.validate_outreach_drafts(raw, master)
    assert validated is not None

    # Application note <= 400 chars
    app_note = validated["application_note"]
    assert app_note["char_count"] <= 400
    assert len(app_note["text"]) <= 400
    # Banned words 'spearheaded', 'revolutionized', 'seamlessly' replaced
    assert "spearheaded" not in app_note["text"].lower()
    assert "revolutionized" not in app_note["text"].lower()
    assert "seamless" not in app_note["text"].lower()

    # LinkedIn DM word count
    dm = validated["linkedin_dm"]
    assert dm["word_count"] > 30

    # Cold email
    email = validated["cold_email"]
    assert email["subject"] == "Distributed Systems & Real-Time Scale at Nicholas & Co"
    assert len(email["bullets"]) == 3
    assert email["word_count"] > 40


def test_validate_outreach_drafts_handles_oversized_text_cleanly():
    """R8: Oversized text is trimmed without breaking words or exceeding 400 chars."""
    raw = {
        "application_note": "A " * 300,  # 600 chars
        "linkedin_dm": "Quick note to connect.",
        "cold_email": {"subject": "Test", "body": "Body", "bullets": ["b1", "b2", "b3"]},
    }
    master = ResumeStructure(basics={"name": "Rajeev Jasti"})
    validated = tailor.validate_outreach_drafts(raw, master)
    assert validated is not None
    assert len(validated["application_note"]["text"]) <= 400
    assert validated["application_note"]["char_count"] <= 400


@pytest.mark.asyncio
async def test_generate_outreach_drafts_end_to_end():
    """R7: generate_outreach_drafts calls Bedrock with decomposition and blueprint and returns validated drafts."""
    called = []

    async def mock_call(system, prompt, temperature=0.3):
        called.append((system, prompt))
        return {
            "application_note": "Built real-time event pipelines handling 150k exec/min. Exact structural parallel to your core streaming ingestion challenges. Open to discussing technical parallels.",
            "linkedin_dm": "Hi Jordan, I noticed your search for a Principal Data Engineer. I lead our data platform at Nicholas & Co, scaling APIs to 200k/min. Open to a brief 10-minute chat?",
            "cold_email": {
                "subject": "Real-time Event Streaming Architecture",
                "body": "Hi Jordan,\n\nI noticed your team is building out high-throughput event processing. Here are 3 areas where my background maps:\n- Real-time pricing API at 200k/min\n- Built in-house PriceIQ\n- Reverse ETL into Salesforce\n\nOpen to a chat?",
                "bullets": ["Real-time pricing API", "Built in-house PriceIQ", "Reverse ETL into Salesforce"],
            },
        }

    master = ResumeStructure(basics={"name": "Rajeev Jasti", "title": "Principal Data Engineer"})
    decomp = {"target_title": "Lead Streaming Engineer", "core_mission": "Real-time ingestion"}
    blueprint = {"target_title": "Lead Streaming Engineer", "hero_roles": ["r1"]}
    anchors = [{"domain_trigger": "scale", "pain_point": "Scale", "proof_points": "200k/min"}]

    drafts = await tailor.generate_outreach_drafts(mock_call, decomp, blueprint, master, narrative_anchors=anchors)
    assert drafts is not None
    assert drafts["application_note"]["char_count"] <= 400
    assert drafts["linkedin_dm"]["word_count"] > 10
    assert len(drafts["cold_email"]["bullets"]) == 3
    assert len(called) == 1
    system, user = called[0]
    assert "You are an executive technical recruiter" in system
    assert "TARGET JOB DECOMPOSITION" in user
    assert "CANDIDATE DOMAIN BRIDGE NARRATIVE ANCHORS" in user
