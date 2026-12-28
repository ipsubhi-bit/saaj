import { expect, it } from "vitest";
import { splitTitle, splitTitles } from "../src/shared/title";
it.each([
  ["Tum Hi Ho (Lyrics) - Arijit Singh | Aashiqui 2 | 7Alfaaz", "7Alfaaz", "Tum Hi Ho", "Arijit Singh"],
  ["Majboor (Lyrics) - Sheheryar Rehan x Zoha Waseem | ", "7Alfaaz", "Majboor", "Sheheryar Rehan x Zoha Waseem"],
  ["Tum Hi Ho (Lyrics)|Arijit Singh|Aashiqui 2|@tseries", "Sankalp", "Tum Hi Ho", "Sankalp"],
  ["Channa Mereya - 8K/4K Music Video | Arijit Singh", "Sony Music India", "Channa Mereya", "Sony Music India"],
  ["Lyrical: Tum Hi Aana | Marjaavaan", "T-Series", "Tum Hi Aana", "T-Series"],
  ["Tumhi Ho Bandhu - Full Video Song | Cocktail", "Sony Music India", "Tumhi Ho Bandhu", "Sony Music India"],
  ["Dhokebaaz - (4K Video) | Afsana Khan, Jaani", "iPop Superhits", "Dhokebaaz", "iPop Superhits"],
  ["Anuv Jain - Arz Kiya Hai (Official Lyrical Video) | Romantic Song", "iPop Superhits", "Arz Kiya Hai", "Anuv Jain"],
  ["Dhanda Nyoliwala - Do Numbari (Official Video) | Mirzapur", "iPop Superhits", "Do Numbari", "Dhanda Nyoliwala"],
  ["The Weeknd - Blinding Lights (Official Video)", "TheWeekndVEVO", "Blinding Lights", "The Weeknd"],
  ["Numb (Official Music Video) [4K UPGRADE] - Linkin Park", "Linkin Park", "Numb", "Linkin Park"],
])("reads %s", (raw, channel, title, artist) => expect(splitTitle(raw, channel)).toEqual({ title, artist }));
it("uses names found elsewhere in the list", () => {
  const f = (raw: string, author: string) => ({ raw, author });
  expect(splitTitles([f("Arijit Singh - Jab Talak", "iPop"), f("Tum Hi Ho (Lyrics) - Arijit Singh", "7Alfaaz"), f("Sanam Re - Arijit Singh (Lyrics)", "Bam"), f("Arijit Singh | Saanson Ko - Lyrical Video | Mannara", "Sony")]))
    .toEqual([{ title: "Jab Talak", artist: "Arijit Singh" }, { title: "Tum Hi Ho", artist: "Arijit Singh" }, { title: "Sanam Re", artist: "Arijit Singh" }, { title: "Saanson Ko", artist: "Arijit Singh" }]);
});
it("trusts a searched name that is credited once, but not a searched song", () => {
  const f = (raw: string, author: string) => ({ raw, author });
  expect(splitTitles([f("Tujhko", "Arijit Singh"), f("Arijit Singh | Saanson Ko - Lyrical Video", "Sony")], "arijit singh")[1]).toEqual({ title: "Saanson Ko", artist: "Arijit Singh" });
  expect(splitTitles([f("Tum Hi Ho | Arijit Singh | Aashiqui 2", "Melody")], "tum hi ho")[0].title).toBe("Tum Hi Ho");
});
it("does not mistake a searched song for a singer", () => {
  const f = (raw: string, author: string) => ({ raw, author });
  const r = splitTitles([f("Tum Hi Ho - Piano", "Someone"), f("Arijit Singh - Tum Hi Ho", "A"), f("Tum Hi Ho (Lyrics) - Arijit Singh", "B"), f("Tum Hi Ho | Arijit Singh | Aashiqui 2", "C"), f("Tum Hi Ho (8D Audio) || Aashiqui 2 || Arijit Singh", "D")], "tum hi ho");
  expect(r.slice(1).map((x) => x.title)).toEqual(["Tum Hi Ho", "Tum Hi Ho", "Tum Hi Ho", "Tum Hi Ho"]);
});
