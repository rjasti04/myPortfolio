"""The suite hashes at bcrypt's minimum cost; production keeps cost 12.

tests/backend/conftest.py lowers `security.BCRYPT_ROUNDS` for speed. These two
tests hold both halves of that bargain: the override is live, and it never
leaks into the source the API runs.
"""

import ast
from pathlib import Path

from server.auth import security

SECURITY_SOURCE = Path(security.__file__)


def test_test_harness_uses_cost_4():
    hashed = security.get_password_hash("x")
    assert hashed.startswith("$2b$04$"), hashed
    assert security.verify_password("x", hashed)


def test_production_cost_is_12():
    tree = ast.parse(SECURITY_SOURCE.read_text(encoding="utf-8"))
    values = [
        node.value.value
        for node in tree.body
        if isinstance(node, ast.Assign)
        and any(isinstance(t, ast.Name) and t.id == "BCRYPT_ROUNDS" for t in node.targets)
        and isinstance(node.value, ast.Constant)
    ]
    assert values == [12], values
