// One fixture per framework row: a skipped test, a hollow test and an asserting test, in that order.
export const ROWS = [
  { id: "node-test", file: "tests/add.test.mjs", names: ["skipped", "hollow", "asserts"], reason: "flaky", text:
    'import { test } from "node:test";\nimport assert from "node:assert/strict";\nimport { add } from "../src/add.mjs";\n\n'
    + 'test("skipped", { skip: "flaky" }, () => {\n  assert.equal(add(1, 2), 3);\n});\n\ntest("hollow", () => {\n  add(1, 2);\n});\n\n'
    + 'test("asserts", () => {\n  assert.equal(add(1, 2), 3);\n});\n' },
  { id: "jest", file: "src/add.test.js", names: ["skipped", "hollow", "asserts"], reason: null, text:
    'import { add } from "./add";\n\ntest.skip("skipped", () => {\n  expect(add(1, 2)).toBe(3);\n});\n\n'
    + 'test("hollow", () => {\n  add(1, 2);\n});\n\ntest("asserts", () => {\n  expect(add(1, 2)).toBe(3);\n});\n' },
  { id: "vitest", file: "src/add.test.ts", names: ["skipped", "hollow", "asserts"], reason: null, text:
    'import { expect, test } from "vitest";\nimport { add } from "./add";\n\ntest.skip("skipped", () => {\n  expect(add(1, 2)).toBe(3);\n});\n\n'
    + 'test("hollow", () => {\n  add(1, 2);\n});\n\ntest("asserts", () => {\n  expect(add(1, 2)).toBe(3);\n});\n' },
  { id: "mocha", file: "test/add.spec.js", names: ["skipped", "hollow", "asserts"], reason: null, text:
    'import { assert } from "chai";\nimport { add } from "../src/add.js";\n\ndescribe("add", function () {\n'
    + '  it.skip("skipped", function () {\n    assert.equal(add(1, 2), 3);\n  });\n\n  it("hollow", function () {\n    add(1, 2);\n  });\n\n'
    + '  it("asserts", function () {\n    assert.equal(add(1, 2), 3);\n  });\n});\n' },
  { id: "pytest", file: "tests/test_add.py", names: ["test_skipped", "test_hollow", "test_asserts"], reason: "flaky", text:
    'import pytest\nfrom app.add import add\n\n\n@pytest.mark.skip(reason="flaky")\ndef test_skipped():\n    assert add(1, 2) == 3\n\n\n'
    + 'def test_hollow():\n    add(1, 2)\n\n\ndef test_asserts():\n    assert add(1, 2) == 3\n' },
  { id: "unittest", file: "tests/test_add_case.py", names: ["test_skipped", "test_hollow", "test_asserts"], reason: "flaky", text:
    'import unittest\nfrom app.add import add\n\n\nclass AddTest(unittest.TestCase):\n    @unittest.skip("flaky")\n    def test_skipped(self):\n'
    + '        self.assertEqual(add(1, 2), 3)\n\n    def test_hollow(self):\n        add(1, 2)\n\n    def test_asserts(self):\n'
    + '        self.assertEqual(add(1, 2), 3)\n' },
  { id: "go-testing", file: "pkg/add_test.go", names: ["TestSkipped", "TestHollow", "TestAsserts"], reason: "flaky", text:
    'package pkg\n\nimport "testing"\n\nfunc TestSkipped(t *testing.T) {\n\tt.Skip("flaky")\n\tif Add(1, 2) != 3 {\n\t\tt.Errorf("bad sum")\n\t}\n}\n\n'
    + 'func TestHollow(t *testing.T) {\n\tAdd(1, 2)\n}\n\nfunc TestAsserts(t *testing.T) {\n\tif Add(1, 2) != 3 {\n\t\tt.Errorf("bad sum")\n\t}\n}\n' },
  { id: "rust", file: "src/lib.rs", names: ["skipped", "hollow", "asserts"], reason: "flaky", text:
    'pub fn add(a: i32, b: i32) -> i32 {\n    a + b\n}\n\n#[cfg(test)]\nmod tests {\n    use super::*;\n\n'
    + '    #[test]\n    #[ignore = "flaky"]\n    fn skipped() {\n        assert_eq!(add(1, 2), 3);\n    }\n\n'
    + '    #[test]\n    fn hollow() {\n        add(1, 2);\n    }\n\n    #[test]\n    fn asserts() {\n        assert_eq!(add(1, 2), 3);\n    }\n}\n' },
  { id: "xunit", file: "Acme.Tests/AddTests.cs", names: ["Skipped", "Hollow", "Asserts"], reason: "flaky", text:
    'using Xunit;\nusing Acme;\n\npublic class AddTests\n{\n    [Fact(Skip = "flaky")]\n    public void Skipped()\n    {\n        Assert.Equal(3, Calc.Add(1, 2));\n    }\n\n'
    + '    [Fact]\n    public void Hollow()\n    {\n        Calc.Add(1, 2);\n    }\n\n    [Fact]\n    public void Asserts()\n    {\n        Assert.Equal(3, Calc.Add(1, 2));\n    }\n}\n' },
  { id: "nunit", file: "Acme.Tests/AddFixture.cs", names: ["Skipped", "Hollow", "Asserts"], reason: "flaky", text:
    'using NUnit.Framework;\nusing Acme;\n\n[TestFixture]\npublic class AddFixture\n{\n    [Test]\n    [Ignore("flaky")]\n    public void Skipped()\n    {\n        Assert.That(Calc.Add(1, 2), Is.EqualTo(3));\n    }\n\n'
    + '    [Test]\n    public void Hollow()\n    {\n        Calc.Add(1, 2);\n    }\n\n    [Test]\n    public void Asserts()\n    {\n        Assert.That(Calc.Add(1, 2), Is.EqualTo(3));\n    }\n}\n' },
  { id: "mstest", file: "Acme.UnitTests/AddMethods.cs", names: ["Skipped", "Hollow", "Asserts"], reason: "flaky", text:
    'using Microsoft.VisualStudio.TestTools.UnitTesting;\nusing Acme;\n\n[TestClass]\npublic class AddMethods\n{\n    [TestMethod]\n    [Ignore("flaky")]\n    public void Skipped()\n    {\n        Assert.AreEqual(3, Calc.Add(1, 2));\n    }\n\n'
    + '    [TestMethod]\n    public void Hollow()\n    {\n        Calc.Add(1, 2);\n    }\n\n    [TestMethod]\n    public void Asserts()\n    {\n        Assert.AreEqual(3, Calc.Add(1, 2));\n    }\n}\n' },
  { id: "junit4", file: "src/test/java/acme/AddTest.java", names: ["skipped", "hollow", "asserts"], reason: "flaky", text:
    'package acme;\n\nimport static org.junit.Assert.assertEquals;\n\nimport org.junit.Ignore;\nimport org.junit.Test;\n\npublic class AddTest {\n'
    + '    @Ignore("flaky")\n    @Test\n    public void skipped() {\n        assertEquals(3, Calc.add(1, 2));\n    }\n\n'
    + '    @Test\n    public void hollow() {\n        Calc.add(1, 2);\n    }\n\n    @Test\n    public void asserts() {\n        assertEquals(3, Calc.add(1, 2));\n    }\n}\n' },
  { id: "junit5", file: "src/test/java/acme/AddTests.java", names: ["skipped", "hollow", "asserts"], reason: "flaky", text:
    'package acme;\n\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\nimport org.junit.jupiter.api.Disabled;\nimport org.junit.jupiter.api.Test;\n\nclass AddTests {\n'
    + '    @Disabled("flaky")\n    @Test\n    void skipped() {\n        assertEquals(3, Calc.add(1, 2));\n    }\n\n'
    + '    @Test\n    void hollow() {\n        Calc.add(1, 2);\n    }\n\n    @Test\n    void asserts() {\n        assertEquals(3, Calc.add(1, 2));\n    }\n}\n' },
];
