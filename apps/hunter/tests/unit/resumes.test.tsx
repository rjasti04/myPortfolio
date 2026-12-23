import { within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { copyFile, DOCUMENTS, experiment, linkedInText, resumeFile, SEARCHES, translation, variant } from "../stand-in";
import { address, heading, open, screen, settle, status, waitFor } from "./page";

const DOCS = "GET /hunter/documents";
const EXPERIMENTS = "GET /hunter/experiments";

/** Opens Resumes. The server's answers can be replaced one by one. */
async function openResumes(answers: Parameters<typeof open>[1] = {}, path = "/resumes") {
  const page = await open(path, {
    [DOCS]: DOCUMENTS,
    [EXPERIMENTS]: { items: [] },
    "GET /hunter/searches": SEARCHES,
    ...answers,
  });
  await heading("Resumes");
  await screen.findByRole("region", { name: "Translate & LinkedIn" });
  return page;
}

const part = (name: string | RegExp) => within(screen.getByRole("region", { name }));
const yours = () => part(/^Your resumes/);
const item = (name: string) => screen.getByRole("heading", { level: 3, name }).closest("li") as HTMLElement;
const question = () => within(screen.getByRole("alertdialog"));
const bodies = (sent: { json: unknown }[]) => sent.map(({ json }) => json);

describe("your resumes", () => {
  it("lists each base resume with what is known of it, and its copies under it", async () => {
    const archived = resumeFile({ id: "resume-3", label: "Old", active: false, archived_at: "2026-10-01T00:00:00Z" });
    const unread = resumeFile({ id: "resume-4", label: "Scan", active: false, parsed: false });
    const approved = copyFile({
      id: "copy-2",
      state: "approved",
      application: { id: "job-7", title: "Data Architect", company: "Proseware", status: "awaiting_submission" },
    });
    await openResumes({ [DOCS]: { items: [...DOCUMENTS.items, archived, unread, approved] } });

    const first = within(item("Data roles 2026"));
    expect(first.getByText("Default")).toBeVisible();
    expect(first.getByText(/^Sam-Example\.docx · Uploaded .+2026 · 47 KB$/)).toBeVisible();
    expect(first.getByText("1 tailored copy")).toBeVisible();
    // The default is not offered again, and Upload is the one primary action.
    expect(first.queryByRole("button", { name: /Make default/ })).toBeNull();
    expect(within(item("Platform.docx")).getByText(/^Uploaded .+ · 2\.3 MB$/)).toBeVisible();
    expect(within(item("Platform.docx")).getByText("No tailored copies yet")).toBeVisible();
    expect(within(item("Old")).getByText("Archived")).toBeVisible();
    expect(within(item("Old")).queryByRole("button", { name: /Make default/ })).toBeNull();
    expect(within(item("Scan")).getByText("Could not be read")).toBeVisible();
    expect(within(item("Scan")).getByRole("button", { name: "Retry reading: Scan" })).toBeVisible();

    expect(first.getByText("Tailored copies (2)")).toBeInTheDocument();
    const draft = first.getByText("Staff Data Engineer · Tailspin Energy").closest("li") as HTMLElement;
    expect(within(draft).getByText("Draft")).toBeInTheDocument();
    expect(within(draft).getByText("Ready for review")).toBeInTheDocument();
    expect(
      within(draft).getByRole("link", { name: "Open the job Staff Data Engineer · Tailspin Energy" }),
    ).toHaveAttribute("href", "/hunter/jobs/job-4");
    expect(within(draft).getByRole("button", { name: /^Delete the draft copy/ })).toBeInTheDocument();
    const final = first.getByText("Data Architect · Proseware").closest("li") as HTMLElement;
    expect(within(final).getByText("Approved")).toBeInTheDocument();
    expect(
      within(final).getByRole("button", { name: "Download tailored resume for Data Architect · Proseware" }),
    ).toBeInTheDocument();
    // Only a draft can go.
    expect(within(final).queryByRole("button", { name: /^Delete/ })).toBeNull();
    expect(screen.getAllByRole("button", { name: /^Upload/ }).map(({ textContent }) => textContent)).toEqual([
      "Upload",
    ]);
  });

  it("keeps the copies whose base resume is gone apart, and says why", async () => {
    const orphan = copyFile({ id: "copy-9", parent_id: "gone", application: null, label: "Old copy" });
    await openResumes({ [DOCS]: { items: [resumeFile(), orphan] } });
    expect(yours().getByRole("heading", { name: "Other tailored copies" })).toBeVisible();
    expect(yours().getByText("Their base resume is gone.")).toBeVisible();
    expect(yours().getByText("Other tailored copies (1)")).toBeInTheDocument();
    expect(yours().getByText("Job removed")).toBeInTheDocument();
  });

  it("asks for a default while there is none", async () => {
    const items = [resumeFile({ active: false }), resumeFile({ id: "resume-2", label: "Platform", active: false })];
    await openResumes({ [DOCS]: { items } });
    expect(screen.getByText("Choose a default resume: Hunter tailors from it.")).toBeVisible();
  });

  it("says what to do when there is none at all", async () => {
    await openResumes({ [DOCS]: { items: [] } });
    expect(screen.getByText("No base resumes yet")).toBeVisible();
    expect(await screen.findByText("Upload at least two base resumes to run an experiment.")).toBeVisible();
    expect(screen.getByText("Upload a base resume first: the LinkedIn text is written from it.")).toBeVisible();
  });

  it("makes another the default, refreshes the list and Today's setup, and keeps the focus there", async () => {
    const { user, routes, to } = await open("/", {
      [DOCS]: DOCUMENTS,
      [EXPERIMENTS]: { items: [] },
      "GET /hunter/searches": SEARCHES,
      "POST /hunter/documents/resume-2/activate": () => {
        routes[DOCS] = {
          items: DOCUMENTS.items.map((document) => ({ ...document, active: document.id === "resume-2" })),
        };
        return resumeFile({ id: "resume-2", active: true });
      },
    });
    await heading("Nothing needs you right now");
    await user.click(screen.getAllByRole("link", { name: "Resumes" })[0] as HTMLElement);
    await user.click(await screen.findByRole("button", { name: "Make default: Platform.docx" }));
    expect(await screen.findByText("Platform.docx is now your default resume.")).toBeVisible();
    expect(to("POST /hunter/documents/resume-2/activate")).toHaveLength(1);
    await waitFor(() => expect(within(item("Platform.docx")).getByText("Default")).toBeVisible());
    expect(to(DOCS)).toHaveLength(2);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Platform.docx" })).toHaveFocus());
    // Today asks for its checklist again when it is next opened.
    await user.click(screen.getAllByRole("link", { name: "Today" })[0] as HTMLElement);
    await heading("Nothing needs you right now");
    await waitFor(() => expect(to("GET /hunter/setup")).toHaveLength(2));
  });

  it("asks Hunter to read one again, and says why when it cannot", async () => {
    const unread = resumeFile({ id: "resume-4", label: "Scan", active: false, parsed: false });
    const { user } = await openResumes({
      [DOCS]: { items: [resumeFile(), unread] },
      "POST /hunter/documents/resume-4/parse": status(422, "parse_failed"),
    });
    await user.click(screen.getByRole("button", { name: "Retry reading: Scan" }));
    expect(await within(item("Scan")).findByText(/Hunter could not read that resume/)).toBeVisible();
  });

  it("renames in a field: not empty, Escape gives it up, and a refusal stands by it", async () => {
    const { user, routes, to } = await openResumes({
      "PATCH /hunter/documents/resume-1": () => {
        routes[DOCS] = { items: [resumeFile({ label: "Data 2027" }), ...DOCUMENTS.items.slice(1)] };
        return resumeFile({ label: "Data 2027" });
      },
    });
    const toggle = screen.getByRole("button", { name: "Rename Data roles 2026" });
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    const field = screen.getByRole("textbox", { name: "New name for Data roles 2026" });
    expect(field).toHaveFocus();
    expect(field).toHaveAttribute("maxlength", "120");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("textbox", { name: /New name/ })).toBeNull();
    await waitFor(() => expect(toggle).toHaveFocus());

    await user.click(toggle);
    await user.clear(screen.getByRole("textbox", { name: /New name/ }));
    await user.click(screen.getByRole("button", { name: "Save the new name for Data roles 2026" }));
    expect(screen.getByRole("textbox", { name: /New name/ })).toHaveAccessibleDescription(
      "Enter a name for this resume.",
    );
    expect(to("PATCH /hunter/documents/resume-1")).toEqual([]);

    await user.type(screen.getByRole("textbox", { name: /New name/ }), "  Data 2027 {Enter}");
    expect(await screen.findByText("Renamed to “Data 2027”.")).toBeVisible();
    expect(bodies(to("PATCH /hunter/documents/resume-1"))).toEqual([{ label: "Data 2027" }]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Rename Data 2027" })).toHaveFocus());
  });

  it("shows a refused name by the field", async () => {
    const { user } = await openResumes({ "PATCH /hunter/documents/resume-1": status(409, "variant_in_experiment") });
    await user.click(screen.getByRole("button", { name: "Rename Data roles 2026" }));
    await user.type(screen.getByRole("textbox", { name: /New name/ }), "x{Enter}");
    expect(await screen.findByText(/This resume is part of a running experiment/)).toBeVisible();
    expect(screen.getByRole("textbox", { name: /New name/ })).toBeVisible();
  });

  it("deletes a resume after a question that names its drafts, and the jobs follow", async () => {
    const { user, routes, to } = await openResumes({
      "DELETE /hunter/documents/resume-1": () => {
        routes[DOCS] = { items: [DOCUMENTS.items[1]] };
        return new Response(null, { status: 204 });
      },
    });
    await user.click(screen.getByRole("button", { name: "Delete Data roles 2026" }));
    expect(question().getByRole("heading", { name: "Delete “Data roles 2026”?" })).toBeVisible();
    expect(
      question().getByText(
        "1 draft tailored copy is deleted with it: Staff Data Engineer · Tailspin Energy. Its job goes back to the queue, to be tailored again.",
      ),
    ).toBeVisible();
    await user.click(question().getByRole("button", { name: "Cancel" }));
    expect(to("DELETE /hunter/documents/resume-1")).toEqual([]);

    await user.click(screen.getByRole("button", { name: "Delete Data roles 2026" }));
    await user.click(question().getByRole("button", { name: "Delete resume" }));
    expect(await screen.findByText("Deleted “Data roles 2026”.")).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Data roles 2026" })).toBeNull());
    // A draft's job went back to the queue.
    expect(to("GET /hunter/applications").length).toBeGreaterThan(0);
    await waitFor(() => expect(screen.getByRole("heading", { name: /^Your resumes/ })).toHaveFocus());
  });

  it("says why a resume cannot go, in place of its button, and shows a refusal", async () => {
    const kept = resumeFile({
      id: "resume-2",
      label: "Kept",
      active: false,
      deletable: false,
      delete_blocked: "kept_as_record",
    });
    const { user } = await openResumes({
      [DOCS]: { items: [resumeFile(), kept] },
      "DELETE /hunter/documents/resume-1": status(409, "document_in_use"),
    });
    expect(within(item("Kept")).getByText("Kept as the record of an application")).toBeVisible();
    expect(within(item("Kept")).queryByRole("button", { name: /^Delete/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Delete Data roles 2026" }));
    await user.click(question().getByRole("button", { name: "Delete resume" }));
    expect(
      await within(item("Data roles 2026")).findByText(/This resume is kept as an application's record/),
    ).toBeVisible();
  });

  it("deletes a draft copy after a question, and sends its job back to the queue", async () => {
    const { user, routes, to } = await openResumes({
      "DELETE /hunter/documents/copy-1": () => {
        routes[DOCS] = { items: DOCUMENTS.items.slice(0, 2) };
        return new Response(null, { status: 204 });
      },
    });
    await user.click(screen.getByText("Tailored copies (1)"));
    await user.click(
      screen.getByRole("button", { name: "Delete the draft copy for Staff Data Engineer · Tailspin Energy" }),
    );
    expect(question().getByText("The job goes back to the queue, to be tailored again.")).toBeVisible();
    await user.click(question().getByRole("button", { name: "Delete draft" }));
    expect(await screen.findByText("Draft copy deleted. Its job is back in the queue.")).toBeVisible();
    expect(to("DELETE /hunter/documents/copy-1")).toHaveLength(1);
    await waitFor(() => expect(screen.queryByText("Tailored copies (1)")).toBeNull());
    expect(screen.getByRole("heading", { name: /^Your resumes/ })).toHaveFocus();
  });

  it("downloads a resume under the name the server gives, or its own", async () => {
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const headers = { "Content-Disposition": 'attachment; filename="Sam.docx"' };
    const { user } = await openResumes({
      "GET /hunter/documents/resume-1/file": () => new Response("file", { headers }),
      "GET /hunter/documents/resume-2/file": () => new Response("file"),
    });
    await user.click(screen.getByRole("button", { name: "Download Data roles 2026" }));
    expect(await screen.findByText("Downloaded Sam.docx.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Download Platform.docx" }));
    expect(await screen.findByText("Downloaded Platform.docx.")).toBeVisible();
    expect(names).toEqual(["Sam.docx", "Platform.docx"]);
  });
});

describe("adding a resume", () => {
  const pdf = () => new File(["%PDF-1.7"], "Sam-2027.pdf", { type: "application/pdf" });

  it("asks for a file first, then sends it with its name and whether it is the default", async () => {
    const { user, to, routes } = await openResumes({
      "POST /hunter/documents": () => {
        routes[DOCS] = {
          items: [...DOCUMENTS.items, resumeFile({ id: "resume-5", label: "Sam 2027", active: false })],
        };
        return resumeFile({ id: "resume-5" });
      },
    });
    await user.click(screen.getByRole("button", { name: "Upload" }));
    const picker = screen.getByLabelText("File (PDF or Word)");
    expect(picker).toHaveAccessibleDescription("Choose a PDF or Word file first.");
    expect(picker).toHaveFocus();
    expect(to("POST /hunter/documents")).toEqual([]);

    await user.upload(picker, pdf());
    expect(screen.getByText("Chosen: Sam-2027.pdf")).toBeVisible();
    await user.type(screen.getByRole("textbox", { name: "Name (optional)" }), " Sam 2027 ");
    const isDefault = screen.getByRole("checkbox", { name: "Make it the default resume" });
    expect(isDefault).toBeChecked();
    await user.click(isDefault);
    await user.click(screen.getByRole("button", { name: "Upload" }));
    expect(await screen.findByText("Uploaded “Sam 2027”.")).toBeVisible();

    const [sent] = to("POST /hunter/documents");
    expect((sent?.form?.get("file") as File).name).toBe("Sam-2027.pdf");
    expect(sent?.form?.get("label")).toBe("Sam 2027");
    expect(sent?.form?.get("activate")).toBe("false");
    // The browser writes the multipart type, with its boundary.
    expect(sent?.headers.get("Content-Type")).toBeNull();
    expect(await screen.findByRole("heading", { name: "Sam 2027" })).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Make it the default resume" })).toBeChecked();
    expect(screen.queryByText(/^Chosen:/)).toBeNull();
  });

  it("takes a file that is dropped on the form", async () => {
    const { to } = await openResumes({ "POST /hunter/documents": resumeFile({ id: "resume-5" }) });
    const form = screen.getByRole("form", { name: "Add a base resume" });
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.drop(form, { dataTransfer: { files: [pdf()] } });
    expect(screen.getByText("Chosen: Sam-2027.pdf")).toBeVisible();
    fireEvent.submit(form);
    expect(await screen.findByText("Uploaded “Sam-2027.pdf”.")).toBeVisible();
    expect(to("POST /hunter/documents")[0]?.form?.get("activate")).toBe("true");
  });

  it("shows a refused file by the form", async () => {
    const { user } = await openResumes({ "POST /hunter/documents": status(415, "unsupported_file_type") });
    await user.upload(screen.getByLabelText("File (PDF or Word)"), pdf());
    await user.click(screen.getByRole("button", { name: "Upload" }));
    expect(await screen.findByText("Upload a PDF or a Word document (.docx).")).toBeVisible();
  });
});

describe("the note", () => {
  it("can be hidden, and stays hidden", async () => {
    const { user, unmount } = await openResumes();
    expect(screen.getByText(/^Hunter tailors your default resume for each job/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Hide this note" }));
    expect(screen.queryByText(/^Hunter tailors your default resume/)).toBeNull();
    expect(screen.getByRole("heading", { level: 1, name: "Resumes" })).toHaveFocus();
    expect(JSON.parse(localStorage.getItem("hunter.notes.dismissed") ?? "[]")).toEqual(["resumes"]);
    unmount();
    await openResumes();
    expect(screen.queryByText(/^Hunter tailors your default resume/)).toBeNull();
  });
});

describe("experiments", () => {
  const running = experiment();
  const leading = experiment({ verdict: "leader", leader_document_id: "resume-1", p_value: 0.0213 });

  it("shows a running one with its scope, verdict and results, and no way to start another", async () => {
    await openResumes({ [EXPERIMENTS]: { items: [running] } });
    const panel = part("Experiments");
    expect(await panel.findByText(/^Applications from “Data roles in Texas” · Started /)).toBeVisible();
    expect(panel.getByText("Running")).toBeVisible();
    expect(panel.getByText("Still collecting: each resume needs 20 sent.")).toBeVisible();
    const table = within(panel.getByRole("table", { name: "Results for Data vs platform" }));
    expect(table.getAllByRole("row").map((row) => row.textContent)).toEqual([
      "ResumeSentAnsweredResponse rate (95% range)",
      "Data roles 202625312% (5-24%)",
      "Platform.docx00—",
    ]);
    expect(panel.getByText("Stop the running experiment to start another.")).toBeVisible();
    expect(panel.queryByText("Start an experiment")).toBeNull();
    expect(panel.queryByRole("button", { name: /Stop and make/ })).toBeNull();
  });

  it("only loses the search's name when the searches cannot be loaded", async () => {
    await openResumes({ [EXPERIMENTS]: { items: [running] }, "GET /hunter/searches": status(500) });
    expect(await part("Experiments").findByText(/^Applications from “one search”/)).toBeVisible();
  });

  it("stops one after a question, keeping the results", async () => {
    const { user, routes, to } = await openResumes({
      [EXPERIMENTS]: { items: [running] },
      "POST /hunter/experiments/experiment-1/stop": () => {
        routes[EXPERIMENTS] = { items: [{ ...running, status: "stopped", stopped_at: "2026-12-22T10:00:00Z" }] };
        return { ...running, status: "stopped" };
      },
    });
    await user.click(await screen.findByRole("button", { name: "Stop the experiment Data vs platform" }));
    expect(question().getByRole("heading", { name: "Stop “Data vs platform”?" })).toBeVisible();
    await user.click(question().getByRole("button", { name: "Stop experiment" }));
    expect(await screen.findByText("Stopped “Data vs platform”.")).toBeVisible();
    expect(bodies(to("POST /hunter/experiments/experiment-1/stop"))).toEqual([{ adopt_winner: false }]);
    expect(await part("Experiments").findByText("Stopped")).toBeVisible();
    expect(screen.getByRole("heading", { name: "Experiments" })).toHaveFocus();
  });

  it("offers to make the leader the default, asks, and refreshes the resumes", async () => {
    const { user, to } = await openResumes({
      [EXPERIMENTS]: { items: [leading] },
      "POST /hunter/experiments/experiment-1/stop": { ...leading, status: "stopped" },
    });
    expect(await screen.findByText("Data roles 2026 is ahead (p = 0.021).")).toBeVisible();
    expect(within(screen.getByRole("table")).getByText("Ahead")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Stop and make Data roles 2026 active" }));
    expect(
      question().getByRole("heading", { name: "Stop “Data vs platform” and make Data roles 2026 active?" }),
    ).toBeVisible();
    await user.click(question().getByRole("button", { name: "Cancel" }));
    expect(to("POST /hunter/experiments/experiment-1/stop")).toEqual([]);
    await user.click(screen.getByRole("button", { name: "Stop and make Data roles 2026 active" }));
    await user.click(question().getByRole("button", { name: "Stop and make active" }));
    expect(
      await screen.findByText("Stopped “Data vs platform”. Data roles 2026 is now your default resume."),
    ).toBeVisible();
    expect(bodies(to("POST /hunter/experiments/experiment-1/stop"))).toEqual([{ adopt_winner: true }]);
    expect(to(DOCS)).toHaveLength(2);
  });

  it("starts one from two or three resumes, a scope and a minimum, refusing what is wrong first", async () => {
    const third = resumeFile({ id: "resume-3", label: "ML", active: false });
    const { user, to } = await openResumes({
      [DOCS]: { items: [...DOCUMENTS.items, third] },
      "POST /hunter/experiments": experiment(),
    });
    await user.click(await screen.findByText("Start an experiment"));
    const start = () => user.click(screen.getByRole("button", { name: "Start experiment" }));
    await start();
    expect(screen.getByRole("textbox", { name: "Name" })).toHaveAccessibleDescription("Give the experiment a name.");
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Data vs platform");
    await user.click(screen.getByRole("checkbox", { name: "ML" }));
    await start();
    expect(screen.getByText("Choose two or three resumes to compare.")).toBeVisible();
    expect(screen.getByRole("checkbox", { name: "Data roles 2026" })).toHaveFocus();
    await user.click(screen.getByRole("checkbox", { name: "Data roles 2026" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Applications from" }), "Data roles in Texas");
    const minimum = screen.getByRole("spinbutton", { name: "Minimum sent per resume" });
    expect(minimum).toHaveValue(20);
    await user.clear(minimum);
    await user.type(minimum, "5");
    await start();
    expect(minimum).toHaveAccessibleDescription(/Choose a minimum from 10 to 200\./);
    expect(to("POST /hunter/experiments")).toEqual([]);
    await user.clear(minimum);
    await user.type(minimum, "30");
    await start();
    expect(
      await screen.findByText(
        "Started “Data vs platform”. New applications now alternate between the resumes you chose.",
      ),
    ).toBeVisible();
    expect(bodies(to("POST /hunter/experiments"))).toEqual([
      {
        name: "Data vs platform",
        variant_document_ids: ["resume-1", "resume-3"],
        search_id: "search-1",
        min_per_variant: 30,
      },
    ]);
  });

  it("shows a refusal from the server by the form", async () => {
    const { user } = await openResumes({ "POST /hunter/experiments": status(409, "experiment_active") });
    await user.click(await screen.findByText("Start an experiment"));
    await user.type(screen.getByRole("textbox", { name: "Name" }), "Two");
    await user.click(screen.getByRole("checkbox", { name: "Data roles 2026" }));
    await user.click(screen.getByRole("checkbox", { name: "Platform.docx" }));
    await user.click(screen.getByRole("button", { name: "Start experiment" }));
    expect(await screen.findByText(/You already have an experiment running/)).toBeVisible();
  });

  it("asks for a second base resume before it offers the form", async () => {
    await openResumes({ [DOCS]: { items: [resumeFile()] } });
    expect(await screen.findByText("Upload at least two base resumes to run an experiment.")).toBeVisible();
    expect(screen.queryByText("Start an experiment")).toBeNull();
  });

  it("names a stopped one's winner", async () => {
    const won = experiment({
      status: "stopped",
      stopped_at: "2026-12-20T10:00:00Z",
      winner_document_id: "resume-1",
      variants: [variant()],
    });
    await openResumes({ [EXPERIMENTS]: { items: [won] } });
    expect(await screen.findByText("Made active")).toBeVisible();
    expect(screen.getByText(/ · stopped /)).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Stop/ })).toBeNull();
  });
});

describe("translation", () => {
  it("offers the twelve languages in words, and translates the default resume", async () => {
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const { user, to } = await openResumes({
      "POST /hunter/translations": translation({
        id: "t1",
        source_kind: "document",
        source_document_id: "resume-1",
        target_lang: "de",
        passed: false,
        check_result: { passed: false, numbers: { missing: ["40,000"], extra: [] }, length_ratio: 1, untranslated: [] },
        output: { resume: { sections: [] } },
      }),
      "GET /hunter/translations/t1/docx": () => new Response("PK"),
    });
    const translate = part("Translate");
    const language = translate.getByRole("combobox", { name: "Language" });
    expect(within(language).getAllByRole("option")).toHaveLength(12);
    expect(within(language).getByRole("option", { name: "Chinese (Simplified)" })).toBeInTheDocument();
    expect(translate.getByRole("combobox", { name: "Resume" })).toHaveValue("resume-1");
    await user.selectOptions(language, "German");
    await user.click(translate.getByRole("button", { name: "Translate" }));
    expect(await screen.findByText("Translated into German.")).toBeVisible();
    expect(bodies(to("POST /hunter/translations"))).toEqual([
      { source: "document", target_lang: "de", document_id: "resume-1" },
    ]);
    const result = screen.getByRole("heading", { name: "Translation into German" });
    expect(result).toHaveFocus();
    expect(screen.getByText("Check found issues")).toBeVisible();
    expect(screen.getByText("Number 40,000 is missing from the translation.")).toBeVisible();
    expect(screen.getByText(/^Nothing is blocked/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Download the German resume as a Word file" }));
    expect(await screen.findByText("Downloaded resume-de.docx.")).toBeVisible();
    expect(names).toEqual(["resume-de.docx"]);
  });

  it("asks for pasted text first, and shows the translation as text with Copy", async () => {
    const { user, to } = await openResumes({
      "POST /hunter/translations": translation({ output: { text: "<b>Hola</b>" } }),
    });
    const translate = part("Translate");
    await user.click(translate.getByRole("radio", { name: "Text I paste" }));
    expect(translate.queryByRole("combobox", { name: "Resume" })).toBeNull();
    await user.click(translate.getByRole("button", { name: "Translate" }));
    const pasted = translate.getByRole("textbox", { name: "Text to translate" });
    expect(pasted).toHaveAccessibleDescription(/Paste the text to translate\./);
    expect(pasted).toHaveFocus();
    expect(to("POST /hunter/translations")).toEqual([]);
    await user.type(pasted, "<b>Hello</b>");
    await user.click(translate.getByRole("button", { name: "Translate" }));
    const area = await screen.findByRole("textbox", { name: "Translated text (Spanish)" });
    expect(bodies(to("POST /hunter/translations"))).toEqual([
      { source: "text", target_lang: "es", text: "<b>Hello</b>" },
    ]);
    expect(area).toHaveAttribute("readonly");
    expect(area).toHaveValue("<b>Hola</b>");
    expect(document.querySelector("main b")).toBeNull();
    expect(screen.getByText("Check passed")).toBeVisible();
    expect(screen.queryByRole("button", { name: /Word file/ })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Copy the Spanish translation" }));
    expect(await navigator.clipboard.readText()).toBe("<b>Hola</b>");
  });

  it("shows a refusal such as the day's limit by the form", async () => {
    const { user } = await openResumes({ "POST /hunter/translations": status(429, "translation_limit") });
    await user.click(part("Translate").getByRole("button", { name: "Translate" }));
    expect(await screen.findByText(/most translations allowed today/)).toBeVisible();
  });

  it("keeps the pasted text and the result while the reader looks elsewhere", async () => {
    const { user } = await openResumes({ "POST /hunter/translations": translation() });
    await user.click(part("Translate").getByRole("radio", { name: "Text I paste" }));
    await user.type(part("Translate").getByRole("textbox", { name: "Text to translate" }), "Data engineer");
    await user.click(part("Translate").getByRole("button", { name: "Translate" }));
    await screen.findByRole("textbox", { name: "Translated text (Spanish)" });
    await user.click(screen.getAllByRole("link", { name: "Jobs" })[0] as HTMLElement);
    await heading("Jobs");
    await user.click(screen.getAllByRole("link", { name: "Resumes" })[0] as HTMLElement);
    expect(await screen.findByRole("textbox", { name: "Translated text (Spanish)" })).toHaveValue(
      "Ingeniera de datos con seis años de experiencia.",
    );
    await user.click(part("Translate").getByRole("radio", { name: "Text I paste" }));
    expect(part("Translate").getByRole("textbox", { name: "Text to translate" })).toHaveValue("Data engineer");
  });
});

describe("LinkedIn text", () => {
  it("writes a headline and an About with counts, Copy, the English and the check", async () => {
    const { user, to } = await openResumes({ "POST /hunter/linkedin-text": linkedInText() });
    const translate = part("Translate & LinkedIn");
    expect(translate.getByRole("note")).toHaveTextContent(/^Hunter never posts to LinkedIn/);
    const language = translate.getAllByRole("combobox", { name: "Language" })[1] as HTMLElement;
    expect(language).toHaveValue("en");
    await user.selectOptions(language, "French");
    await user.selectOptions(translate.getByRole("combobox", { name: "Tone" }), "Warm");
    await user.click(translate.getByRole("button", { name: "Write LinkedIn text" }));
    expect(await screen.findByText("Your LinkedIn headline and About are ready to copy.")).toBeVisible();
    expect(bodies(to("POST /hunter/linkedin-text"))).toEqual([{ target_lang: "fr", tone: "warm" }]);
    expect(screen.getByRole("heading", { name: "Your LinkedIn text" })).toHaveFocus();

    const headline = within(screen.getByRole("region", { name: "Headline" }));
    const area = headline.getByRole("textbox", { name: "Headline" });
    expect(area).toHaveValue("Ingénieur données");
    expect(area).toHaveAccessibleDescription("17 of 220 characters");
    await user.clear(area);
    await user.type(area, "x".repeat(221));
    expect(area).toHaveAccessibleDescription("221 of 220 characters");
    expect(area).toHaveAttribute("aria-invalid", "true");
    expect(headline.getByRole("button", { name: "Copy the LinkedIn Headline" })).toBeVisible();
    expect(headline.getByText("Data engineer")).toBeInTheDocument();
    expect(headline.getByText("Check passed")).toBeVisible();
    const about = within(screen.getByRole("region", { name: "About" }));
    expect(about.getByText("8 of 2,600 characters")).toBeVisible();
    expect(about.getByText("Number 15 is not in your resume.")).toBeVisible();
  });

  it("sends the chosen resume, and words a refusal", async () => {
    const { user, to } = await openResumes({ "POST /hunter/linkedin-text": status(409, "no_master_resume") });
    const translate = part("Translate & LinkedIn");
    const resume = translate.getAllByRole("combobox", { name: "Resume" })[1] as HTMLElement;
    expect(resume).toHaveValue("");
    await user.selectOptions(resume, "Platform.docx");
    await user.click(translate.getByRole("button", { name: "Write LinkedIn text" }));
    expect(await screen.findByText(/Choose a default resume in Resumes first/)).toBeVisible();
    expect(bodies(to("POST /hunter/linkedin-text"))).toEqual([
      { target_lang: "en", tone: "neutral", document_id: "resume-2" },
    ]);
  });
});

describe("the parts of the page", () => {
  it.each([
    ["#experiments", "Experiments"],
    ["#translate", "Translate & LinkedIn"],
  ])("leads %s to its part", async (hash, name) => {
    await openResumes({}, `/resumes${hash}`);
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name })).toHaveFocus());
    expect(address()).toBe(`/hunter/resumes${hash}`);
  });

  it("says when the resumes could not be loaded, and tries again", async () => {
    const { user, routes } = await open("/resumes", {
      [DOCS]: status(503),
      [EXPERIMENTS]: { items: [] },
      "GET /hunter/searches": SEARCHES,
    });
    expect(await screen.findByText("Your resumes could not be loaded.")).toBeVisible();
    routes[DOCS] = DOCUMENTS;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Data roles 2026" })).toBeVisible();
    await settle();
  });
});
