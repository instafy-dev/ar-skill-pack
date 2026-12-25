# Editing related parts

If the person taps a tire, “just this wheel” includes its rim and hub. “Just this tire” keeps the edit on the tapped mesh. If the intended scope is unclear, ask before editing.

For an explicit assembly or matching set, run `scene-edit part-scope INPUT.glb EXPECTED_GIT_BLOB NODE_INDEX` with the verified pick. This reads the saved scene and checks a fresh export. It recognizes stacks of touching, concentric round parts on a horizontal axis and geometrically matching stacks, including mirrored ones. Compare the returned members, positions and count with the request. If the scope is unclear, missing or different, stop and clarify. Never guess a group from names, silently broaden the edit or switch to a whole-model command.

After `part-scope`, use `scene-edit change-part` with the same pick and one JSON change. Copy the exact group arrays from the current inspection. The first is the selected assembly. Members are in decreasing diameter order. The following numbers are examples only.

- For “make just this wheel 20% bigger in diameter and keep it on the ground” use `{"scope":"assembly","groups":[[2,5,8]],"diameterFactor":1.2,"anchor":"bottom"}`. Use `"center"` for a fixed axle. Check `editedParts` against the part names for the first group’s node indices. Verify each diameter grew 20%, all members share the same axle, thicknesses stayed fixed and the other wheels are unchanged.
- For all matching assemblies use `"scope":"matching"` with every returned group in order, including the first. Keep wheels on the ground unless asked otherwise. Check that the enlarged parts remain attached.
- To color a corresponding member, use the index of the intended member in the first group. For example, if 5 is its rim, `{"scope":"matching","groups":[[2,5,8],[3,6,9]],"memberIndex":5,"color":"#D4AF37"}` colors the two rims. Check the returned editedParts and verify other colors and geometry.

If the next message clearly refers to the copy you just made, verify its GLB, editable scene and record against the current saved revision. A new pick takes priority. Never restore a cleared selection. If Studio reports a stale selection, the view conflicts or the relationship is unclear, stop and ask the person to tap again.

After a worker change, the current `.scene.json` retains the new `followUp` blob and nodeIndex. Check that the blob matches the active GLB and inspect that pick again. The record's `selection` belongs to the parent. Never reuse that index on the current preview or infer a target from a display name.

## Repeat a diameter change on the others

After resizing a single assembly, “do the same to all four” includes the one already changed. Confirm the intended set and prior resize from the conversation. For an ambiguous “make these bigger” ask which parts and by how much, then end the turn.

1. Verify the active copy, its record ID from the saved commit and its direct parent as for undo. Use the active copy’s verified follow-up pick. Put just the previous diameter factor and anchor in a new file, for example `{"diameterFactor":1.2,"anchor":"bottom"}`.
2. Run `scene-edit repeat-size CURRENT.glb EXPECTED_GIT_BLOB NODE_INDEX EXPECTED_RECORD_BLOB PARENT.glb resize.json`. For an older save without `followUp` and no new pick, this inspection alone accepts `from-record` in place of NODE_INDEX. It verifies both saved versions and checks that replaying the original resize reproduces the current preview exactly. It returns the verified current selection and untouched matches without writing a model.
3. Check the returned selection blob against the active GLB and verify all parts and the count. For four wheels there must be three remaining. If anything differs, stop and clarify.
4. Replace the contents of `resize.json` with exactly `nextWrite.resize` (diameterFactor, anchor and groups). Omit `scope`. Run `scene-edit` with `nextWrite.args` and append an unused output stem. The arguments start with `repeat-size` again and include the verified numeric node index. Never switch to `change-part`.
5. Verify `editedParts`, attachment and ground contact. The already resized assembly must stay unchanged.

Use this only for the immediately preceding single-assembly resize. If verification fails, stop and ask to review the saved versions. Never substitute a different model or edit the original to bypass the check.
