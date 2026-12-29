describe("Transaction feed pagination command", () => {
  it("requests the last page once after the matching response has been applied", () => {
    // The response can reach cy.wait before the feed actor accepts it.
    const snapshots = [
      { status: "loading", page: 2, totalPages: 7 },
      { status: "success", page: 1, totalPages: 7 },
      { status: "success", page: 2, totalPages: 8 },
      { status: "success", page: 2, totalPages: 7 },
    ];
    const requests: unknown[] = [];
    let index = -1;
    const feed = {
      getSnapshot() {
        index = Math.min(index + 1, snapshots.length - 1);
        const { status, page, totalPages } = snapshots[index];
        return {
          matches: (state: string) => state === status,
          context: { pageData: { page, totalPages } },
        };
      },
      send(event: string, payload: { page: number }) {
        requests.push({ event, payload, index });
      },
    };
    cy.window().then((win) => {
      Object.assign(win, { delayedFeed: feed });
    });
    cy.nextTransactionFeedPage("delayedFeed", 7, 2);
    cy.then(() => {
      expect(requests).to.deep.equal([{ event: "FETCH", payload: { page: 7 }, index: 3 }]);
    });
  });
});
