Every machine, cluster and cloud account in {APP_NAME} is a simulation that runs inside your browser. This page says what
that covers, what it doesn't, and how to tell the difference.

## In short

- **Nothing is real, so nothing can break.** There is no server behind the terminal, no cloud account and no bill. You
  can delete everything and start again.
- **Nothing you type leaves your browser.** Commands run in the page itself. The [Privacy](/privacy) page lists the few
  things that are counted.
- **Nothing is really downloaded.** `apt-get install`, `docker pull`, `helm repo add` and `git clone` print what the real
  tools print, but the packages, images, charts and repositories come from lists built into the app.
- **The outputs follow the real tools.** Messages, error texts and exit codes are modelled on the versions on the
  [Sources](/sources) page. Each tool is a subset: the options you need for the work, not every option there is.

One thing does run for real: the Python in the machine learning notebooks is the actual Python interpreter, with NumPy,
pandas and scikit-learn, running in your browser. In a notebook that has servers, `requests` is the real library too, but it
only reaches the simulated ones; `psycopg` is a small copy we wrote.

No AI model runs here and no AI service is called. The replies of the simulated LLM server are written by us and say so. Its
embeddings are computed, by a small method over lists of words that mean the same.

## What behaves differently

- **Time is simulated.** Each command takes one second on the machine's clock, and `sleep 60` jumps a minute ahead at once.
- **There is no internet.** Only the hosts, sites and registries a lab was built with can be reached.
- **Full-screen programs are simple.** `nano`, `vi` and `vim` all open the same small editor. `top` prints
  one screen and ends.
- **Prices are examples.** The simulated AWS account bills by the hour so you can practise reading a bill. Check the
  provider's own prices before you plan anything.

## When something is not simulated

A real command or option that isn't here says so, in a line that starts with `opsipelago:`, and names the closest thing
that works. A typo gets the error the real tool gives. So a message that starts with `opsipelago:` is about this app; any
other error is part of the exercise.

Missing something you need? Use **Suggest a lesson** at the bottom of the page. If an output is wrong, use **Report a mistake**.

{SIMULATED_LISTS}
