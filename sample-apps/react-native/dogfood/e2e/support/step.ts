export const step = async (name: string, body: () => PromiseLike<unknown>) => {
  try {
    await body();
  } catch (error) {
    if (error instanceof Error) error.message = `[${name}] ${error.message}`;
    throw error;
  }
};
