import React from "react";
import { describe, expect, test, vi } from "vitest";
import { render, fireEvent, waitFor } from "@testing-library/react";
import CommentForm from "../CommentForm";

const transactionId = "transaction-1";

const getInput = () =>
  document.querySelector(
    `[data-test="transaction-comment-input-${transactionId}"]`
  ) as HTMLInputElement;

const getForm = () => getInput().closest("form") as HTMLFormElement;

const setComment = (value: string) => {
  fireEvent.change(getInput(), { target: { value } });
};

// Gives any pending Formik/yup validation promises a chance to settle so we
// can assert that nothing happened as a result of an invalid submission.
const flushAsyncWork = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("CommentForm", () => {
  test.each([
    ["", "a blank"],
    ["   ", "a whitespace-only"],
  ])(
    "does not send the comment when the input is %j (%s comment) and keeps the form usable",
    async (content: string) => {
      const transactionComment = vi.fn();
      render(<CommentForm transactionId={transactionId} transactionComment={transactionComment} />);

      setComment(content);
      fireEvent.submit(getForm());
      await flushAsyncWork();

      expect(transactionComment).not.toHaveBeenCalled();

      // The form must remain usable: the input is still present, enabled,
      // and a subsequent valid comment can still be typed and submitted.
      const input = getInput();
      expect(input).not.toBeDisabled();

      setComment("Now a valid comment");
      fireEvent.submit(getForm());

      await waitFor(() => expect(transactionComment).toHaveBeenCalledTimes(1));
      expect(transactionComment).toHaveBeenCalledWith({
        transactionId,
        content: "Now a valid comment",
      });
    }
  );

  test("sends a valid comment exactly once", async () => {
    const transactionComment = vi.fn();
    render(<CommentForm transactionId={transactionId} transactionComment={transactionComment} />);

    setComment("Great job!");
    fireEvent.submit(getForm());

    await waitFor(() => expect(transactionComment).toHaveBeenCalledTimes(1));
    expect(transactionComment).toHaveBeenCalledWith({
      transactionId,
      content: "Great job!",
    });

    await flushAsyncWork();
    expect(transactionComment).toHaveBeenCalledTimes(1);
  });
});
