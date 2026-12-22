import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { overrideMock } from "@/ipc/mock";
import { renderInApp } from "@/test/app";
import { Markdown, webAddress } from "./Markdown";
import { hostOf, isInsecure, toAddress, tokenPage } from "./platforms";

const base = "https://git.example.org/harbor/api";

describe("addresses", () => {
  it("accepts what people type, and knows when a token would travel in clear", () => {
    expect(toAddress(" git.example.org/ ")).toBe("https://git.example.org");
    expect(isInsecure("http://git.example.org")).toBe(true);
    expect(isInsecure("http://localhost:3000")).toBe(false);
    expect(isInsecure("http://127.0.0.1.example.org")).toBe(true);
    expect(hostOf(tokenPage("github", "https://github.com"))).toBe("github.com");
  });

  it("only gives web addresses to the browser", () => {
    expect(webAddress("docs/a.md", base)).toBe(`${base}/docs/a.md`);
    for (const href of ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,x", "#top", undefined]) {
      expect(webAddress(href, base)).toBeNull();
    }
  });
});

describe("text from a platform", () => {
  it("has no HTML, no link that leaves the window, and no image before the user agrees", async () => {
    const opened = vi.fn();
    const restore = overrideMock("app_open_url", opened);
    const text = `**bold** <img src=x onerror="alert(1)"> <script>alert(2)</script>
[bad](javascript:alert(3)) [good](https://example.org/a) ![Plan](https://images.example.org/p.png)`;
    const { container } = await renderInApp(<Markdown text={text} base={base} />);
    expect(container.querySelector("img, script, a")).toBeNull();
    expect(screen.getByText("bold").tagName).toBe("STRONG");
    expect(screen.queryByRole("link", { name: "bad" })).toBeNull();
    fireEvent.click(screen.getByRole("link", { name: "good" }));
    await vi.waitFor(() => expect(opened).toHaveBeenCalledWith({ url: "https://example.org/a" }));
    fireEvent.click(screen.getByRole("button", { name: /Show the image from images.example.org/ }));
    expect(screen.getByRole("img", { name: "Plan" })).toHaveAttribute("referrerpolicy", "no-referrer");
    restore();
  });
});

it("draws lists with their boxes", () => {
  render(<Markdown text={"- [x] done\n- [ ] not yet"} base={base} />);
  const [first, second] = screen.getAllByRole("checkbox");
  expect(first).toBeChecked();
  expect(second).not.toBeChecked();
});
