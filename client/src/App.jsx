import { useEffect, useState } from "react";
import api from "./api";

function App() {
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    api
      .get('/hello')
      .then((res) => setMessage(res.data.message))
      .catch((err) => {
        console.error(err);
        setError('Failed to load data');
      });
  }, []);

  return (
    <div>
      <h1>React + Express</h1>
      {message && <p>{message}</p>}
      {error && <p>{error}</p>}
    </div>
  );
}

export default App;