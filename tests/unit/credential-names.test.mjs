import { test } from "node:test";
import assert from "node:assert/strict";
import { looksLikeCredential } from "../../src/worktree/credential-names.mjs";

const flagged = (paths) => paths.filter(looksLikeCredential);

test("the risk signal's patterns match at any depth, in hidden folders, as hidden names and in any case", () => {
  const paths = [".env", ".env.local", "k.pem", "app/server.key", "config/secrets.json", ".config/.env", ".certs/server.key", ".k.pem", "A.PEM", ".ENV"];
  assert.deepEqual(flagged(paths), paths);
});

test("names and folders the signal lacks are flagged", () => {
  const paths = [".netrc", ".npmrc", ".pypirc", ".pgpass", ".htpasswd", ".git-credentials", ".dockercfg", ".docker/config.json",
    "id_rsa", "deploy_ed25519", "prod.tfvars", "office.ovpn", "team.kdbx", "db-password.txt", "client_secret.txt", ".ssh/known_hosts", "secrets/readme"];
  assert.deepEqual(flagged(paths), paths);
});

test("env files named by suffix, Terraform state and service account keys are flagged", () => {
  const paths = ["prod.env", "local.env", "docker/app.env", "terraform.tfstate", "terraform.tfstate.backup", "service-account.json",
    "gcp/my-project_service_account-key.json", "serviceAccountKey.json"];
  assert.deepEqual(flagged(paths), paths);
});

test("an override named after an example file is not a template", () => {
  const paths = [".env.example.local", ".env.sample.production"];
  assert.deepEqual(flagged(paths), paths);
});

test("templates of the env, state and service account names are not flagged", () => {
  assert.deepEqual(flagged([".env.local.example", "prod.env.example", "app.example.env", "example.env", "sample.env", "template.env",
    "terraform.tfstate.example", "service-account.example.json"]), []);
});

test("templates, public keys and ordinary files are not flagged", () => {
  assert.deepEqual(flagged([".env.example", ".env.sample", "secrets.example.json", "id_rsa.pub", "config.json", "graphify-out/.graphify_root", "scripts/redaction-terms.local.txt", "docs/keys.md"]), []);
});
