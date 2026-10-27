"""Unit tests for Hunter 4-pass agentic resume tailoring, burstiness, anti-cliché, and tech aliases."""

import pytest

from server.services.hunter import tailor
from server.services.hunter.documents import Bullet, Experience, Project, ResumeStructure


@pytest.fixture
def master_resume():
    return ResumeStructure(
        target_title=None,
        contact=None,
        summary=[
            Bullet(id="s1", text="Senior backend engineer with 8 years of experience building scalable systems.", sources=["s1"]),
        ],
        experience=[
            Experience(
                id="e1",
                employer="Acme Corp",
                title="Staff Engineer",
                start="2021",
                end="Present",
                bullets=[
                    Bullet(id="e1b1", text="Built distributed payments pipeline in Python and Kafka processing 50k events/sec.", sources=["e1b1"]),
                    Bullet(id="e1b2", text="Optimized PostgreSQL queries, cutting latency by 40%.", sources=["e1b2"]),
                ],
            ),
        ],
        projects=[
            Project(
                id="p1",
                name="CloudPlatform",
                bullets=[
                    Bullet(id="p1b1", text="Automated deployment pipelines using Kubernetes and Terraform.", sources=["p1b1"]),
                ],
            ),
        ],
        skills=["Python", "Kafka", "PostgreSQL", "k8s", "AWS"],
    )


def test_tech_aliases_expansion_in_ranking(master_resume):
    jd_text = "We are seeking an engineer skilled in Kubernetes and Amazon Web Services."
    ranked = tailor._ranked_skills(master_resume.skills, jd_text)
    # k8s and AWS should be ranked at the front because of alias matching
    assert ranked[0] in ("k8s", "AWS")
    assert ranked[1] in ("k8s", "AWS")


def test_assemble_preserves_target_title(master_resume):
    data = {
        "summary": [{"text": "Targeted summary", "sources": ["s1"]}],
        "experience": [{"ref": "e1", "bullets": [{"text": "Targeted bullet", "sources": ["e1b1"]}]}],
        "projects": [],
        "target_title": "Principal Distributed Systems Architect",
    }
    result = tailor.assemble(master_resume, data, "Python JD", target_title="Override Title")
    assert result.target_title == "Override Title"

    result_from_data = tailor.assemble(master_resume, data, "Python JD")
    assert result_from_data.target_title == "Principal Distributed Systems Architect"


@pytest.mark.asyncio
async def test_decompose_jd():
    calls = []

    async def mock_call(system, prompt, temperature=0.2, top_p=None, max_tokens=16000):
        calls.append({"system": system, "temperature": temperature})
        return {
            "target_title": "Senior Cloud Infrastructure Engineer",
            "core_mission": "Build resilient cloud infrastructure.",
            "hard_requirements": ["Python", "Kubernetes", "AWS"],
            "nice_to_haves": ["Terraform"],
            "primary_stack": ["Python", "K8s"],
            "acronyms": {"k8s": "kubernetes"},
        }

    res = await tailor.decompose_jd(mock_call, "Hiring a Senior Cloud Infrastructure Engineer with Python and K8s.")
    assert res["target_title"] == "Senior Cloud Infrastructure Engineer"
    assert calls[0]["temperature"] == 0.1
    assert "elite technical recruiter" in calls[0]["system"]


@pytest.mark.asyncio
async def test_critic_flags_banned_ai_words(master_resume):
    async def mock_call(system, prompt, temperature=0.2, top_p=None, max_tokens=16000):
        return {"passed": True, "critique": "OK", "flagged_bullets": []}

    draft_with_cliche = {
        "summary": [{"text": "Spearheaded and leveraged seamless paradigms as a testament to innovation.", "sources": ["s1"]}],
        "experience": [],
        "projects": [],
    }

    passed, critique, flagged = await tailor.critic_and_polish(
        mock_call, draft_with_cliche, master_resume, {}, 2
    )
    assert not passed
    assert "Found forbidden AI cliché words" in critique
    assert "spearheaded" in critique or "leveraged" in critique


@pytest.mark.asyncio
async def test_run_agentic_tailoring_full_loop(master_resume):
    call_log = []

    async def mock_call(system, prompt, temperature=0.2, top_p=None, max_tokens=16000):
        call_log.append({"system": system, "temperature": temperature, "top_p": top_p})
        if "recruiter" in system:
            return {"target_title": "Staff Platform Engineer", "hard_requirements": ["Python"]}
        if "architect" in system:
            return {"target_title": "Staff Platform Engineer", "hero_roles": ["e1"], "executive_summary": []}
        if "auditor" in system or "critic" in system:
            return {"passed": True, "critique": "All checks passed", "flagged_bullets": []}
        # Synthesis pass
        return {
            "summary": [{"text": "Engineered distributed systems with high availability.", "sources": ["s1"]}],
            "experience": [{"ref": "e1", "bullets": [{"text": "Built Kafka pipeline processing 50k eps.", "sources": ["e1b1"]}]}],
            "projects": [],
        }

    res, title = await tailor.run_agentic_tailoring(
        mock_call, master_resume, "Job description for Python and Kafka", 2, ["Python"]
    )
    assert title == "Staff Platform Engineer"
    assert res.target_title == "Staff Platform Engineer"
    assert len(call_log) == 4
    # Check temperatures across passes
    assert call_log[0]["temperature"] == 0.1  # Decompose
    assert call_log[1]["temperature"] == 0.3  # Blueprint
    assert call_log[2]["temperature"] == 0.65 # Synthesis
    assert call_log[2]["top_p"] == 0.9
    assert call_log[3]["temperature"] == 0.2  # Critic


@pytest.mark.asyncio
async def test_run_agentic_tailoring_retry_on_critic_failure(master_resume):
    call_count = 0

    async def mock_call(system, prompt, temperature=0.2, top_p=None, max_tokens=16000):
        nonlocal call_count
        call_count += 1
        if "recruiter" in system:
            return {"target_title": "Staff Platform Engineer"}
        if "architect" in system:
            return {"target_title": "Staff Platform Engineer", "hero_roles": ["e1"]}
        if "auditor" in system or "critic" in system:
            # Fail first critic call, pass second
            if call_count == 4:
                return {"passed": False, "critique": "Sentence length is too repetitive. Vary structure.", "flagged_bullets": ["e1b1"]}
            return {"passed": True, "critique": "All checks passed", "flagged_bullets": []}
        # Synthesis pass
        return {
            "summary": [{"text": "Engineered scalable infrastructure.", "sources": ["s1"]}],
            "experience": [{"ref": "e1", "bullets": [{"text": "Built Kafka pipeline.", "sources": ["e1b1"]}]}],
            "projects": [],
        }

    res, title = await tailor.run_agentic_tailoring(
        mock_call, master_resume, "Job description", 2, ["Python"]
    )
    assert res.target_title == "Staff Platform Engineer"
    # Pass 1 (decomp), Pass 2 (blueprint), Pass 3 (synthesis), Pass 4 (critic fail), Pass 5 (retry synthesis), Pass 6 (critic pass)
    assert call_count == 6


def test_model_tailoring_schema_coercion():
    # Coerce string summary, string bullets, dict experience, id instead of ref, long bullet > 1500 chars
    loose_data = {
        "summary": "Experienced distributed systems engineer with deep Python knowledge.",
        "experience": {
            "role_1": [
                "Built an asynchronous data pipeline processing 10k messages per second.",
                "Z" * 2000,  # overly long bullet
            ]
        },
        "projects": {
            "proj_1": ["Created open-source developer toolkit."]
        },
    }
    tailoring = tailor.ModelTailoring(**loose_data)
    assert len(tailoring.summary) == 1
    assert "Experienced distributed" in tailoring.summary[0].text
    assert len(tailoring.experience) == 1
    assert tailoring.experience[0].ref == "role_1"
    assert len(tailoring.experience[0].bullets) == 2
    assert len(tailoring.experience[0].bullets[1].text) == 1500
    assert len(tailoring.projects) == 1
    assert tailoring.projects[0].ref == "proj_1"


def test_assemble_with_positional_fallback_and_missing_sources(master_resume):
    # LLM returned section with no ref matching master role.id, and bullets with no sources
    loose_data = {
        "summary": "Senior engineer.",
        "experience": [
            {
                "id": "unmatched_role_id",
                "bullets": [
                    "Engineered real-time Kafka event processor.",
                ],
            }
        ],
    }
    assembled = tailor.assemble(master_resume, loose_data, "Python JD")
    # First role matched positionally
    assert len(assembled.experience[0].bullets) == 1
    assert assembled.experience[0].bullets[0].text == "Engineered real-time Kafka event processor."
    # An uncited bullet stays uncited: L2 must reject it and L3 must surface it as a claim
    assert assembled.experience[0].bullets[0].sources == []


@pytest.mark.asyncio
async def test_run_agentic_tailoring_synthesis_failure_falls_back(master_resume):
    # If synthesis raises TailoringRejected or unexpected error, it tries direct prompt then select_and_reorder
    async def mock_call(system, prompt, temperature=0.2, top_p=None, max_tokens=16000):
        if "recruiter" in system:
            return {"target_title": "Backend Lead"}
        if "architect" in system:
            return {"target_title": "Backend Lead", "hero_roles": ["e1"]}
        # Fails synthesis and direct prompt
        raise ValueError("Model failed to generate valid response")

    res, title = await tailor.run_agentic_tailoring(
        mock_call, master_resume, "Python JD", 2, ["Python"]
    )
    # Should fall back to select_and_reorder cleanly
    assert res is not None
    assert res.target_title == "Backend Lead"
    assert len(res.experience[0].bullets) > 0
    # Sentences are from master resume
    assert "Built distributed payments pipeline" in res.experience[0].bullets[0].text



def test_ranked_skills_adds_inventory_skills_the_jd_names(master_resume):
    jd_text = "Must know Python, Terraform and Go. Good communication."
    ranked = tailor._ranked_skills(master_resume.skills, jd_text, ["Terraform", "Rust", "python", "Go", ""])
    assert "Terraform" in ranked and "Go" in ranked
    assert "Rust" not in ranked  # the job does not name it
    assert sum(s.lower() == "python" for s in ranked) == 1  # no duplicate of a master skill
    assert set(ranked[:3]) == {"Python", "Terraform", "Go"}


def test_ranked_skills_matches_whole_words_only():
    ranked = tailor._ranked_skills(["SQL"], "Good written skills.", ["Go", "C"])
    assert ranked == ["SQL"]


def test_l1_ranking_ignores_filler_words():
    master = ResumeStructure(
        experience=[
            Experience(
                id="e1",
                employer="Acme",
                title="Engineer",
                start="2020",
                end="2024",
                bullets=[
                    Bullet(id="e1b1", text="Worked with the team and the other teams on all of the work for the years."),
                    Bullet(id="e1b2", text="Tuned Kafka consumers."),
                    Bullet(id="e1b3", text="Wrote internal docs."),
                ],
            )
        ],
    )
    jd = "You will work with the team on Kafka for all the years ahead."
    output = tailor.select_and_reorder(master, jd)
    assert output.experience[0].bullets[0].id == "e1b2"


def test_prompt_recommended_verbs_are_not_scope_verbs():
    from server.services.hunter.verify import scope_verbs_in

    line = next(row for row in tailor._COMMON_RULES.splitlines() if "prefer plain verbs" in row)
    recommended = line.split("prefer plain verbs like", 1)[1]
    assert scope_verbs_in(recommended) == set()


def test_tailored_filename_uses_candidate_name(master_resume):
    from server.services.hunter.applications import _tailored_filename
    from server.services.hunter.documents import Contact

    named = master_resume.model_copy(update={"contact": Contact(name="Jane  O'Doe")})
    assert _tailored_filename(named, "acme", "resume.pdf") == "Jane-O-Doe-resume.pdf"
    assert _tailored_filename(master_resume, "acme", "resume.pdf") == "acme-resume.pdf"
    accented = master_resume.model_copy(update={"contact": Contact(name="José Müller")})
    assert _tailored_filename(accented, "acme", "resume.docx") == "Jose-Muller-resume.docx"
