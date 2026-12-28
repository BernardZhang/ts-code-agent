// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { useState } from 'react';
import { afterEach, expect, it } from 'vitest';

afterEach(cleanup);

function ControlledFormProbe() {
  const [value, setValue] = useState('');
  const [submitted, setSubmitted] = useState('');
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        setSubmitted(value);
      }}
    >
      <label htmlFor="probe-input">Prompt</label>
      <input
        id="probe-input"
        value={value}
        onChange={(event) => setValue(event.target.value)}
      />
      <button type="submit">Send</button>
      <output data-testid="probe-output">{submitted}</output>
    </form>
  );
}

it('supports React 19 controlled form and keyboard interaction in jsdom', async () => {
  const user = userEvent.setup();
  render(<ControlledFormProbe />);
  const input = screen.getByLabelText('Prompt');
  await user.type(input, 'hello agent{Enter}');
  expect(screen.getByTestId('probe-output').textContent).toBe('hello agent');
});
