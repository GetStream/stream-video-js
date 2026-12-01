export abstract class Robot implements PromiseLike<void> {
  private queue: Promise<void> = Promise.resolve();

  protected perform = (action: () => Promise<unknown>): this => {
    this.queue = this.queue.then(async () => {
      await action();
    });
    return this;
  };

  // Awaiting a chain consumes it, including when one of its steps fails.
  then = <TResult1 = void, TResult2 = never>(
    onfulfilled?: ((value: void) => TResult1 | PromiseLike<TResult1>) | null,
    onrejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
  ): PromiseLike<TResult1 | TResult2> => {
    const queue = this.queue;
    this.queue = Promise.resolve();
    return queue.then(onfulfilled, onrejected);
  };
}
