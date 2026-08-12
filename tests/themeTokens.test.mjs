import assert from "node:assert/strict";
import test from "node:test";

import {
  colorToThree,
  colorWithAlpha,
  dark,
  light,
  themeVariables,
} from "../apps/mintea/lib/themeTokens.ts";

test("theme variables expose app and landing tokens from one definition", () => {
  const lightVariables = themeVariables(light);
  const darkVariables = themeVariables(dark);

  assert.equal(lightVariables["--theme-background"], "247 249 247");
  assert.equal(lightVariables["--theme-mint-600"], "19 134 97");
  assert.equal(
    lightVariables["--theme-landing-hero-background"],
    "242 248 244",
  );
  assert.equal(
    lightVariables["--theme-landing-three-leaf-top"],
    "57 183 127",
  );
  assert.notEqual(
    lightVariables["--theme-background"],
    darkVariables["--theme-background"],
  );
  assert.notEqual(
    lightVariables["--theme-landing-hero-background"],
    darkVariables["--theme-landing-hero-background"],
  );

  assert.equal(
    Object.keys(lightVariables).some((name) => name.includes("--theme--")),
    false,
  );
  assert.equal(
    Object.values(lightVariables).every((value) => /^\d+ \d+ \d+$/.test(value)),
    true,
  );
});

test("theme color helpers support native and translucent web consumers", () => {
  assert.equal(colorToThree("#4BE0A7"), 0x4be0a7);
  assert.equal(colorWithAlpha("#4BE0A7", 0.5), "rgba(75, 224, 167, 0.5)");
});
