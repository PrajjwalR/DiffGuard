import { BRAND } from '../brand';
import { Link } from '../router';
import { buttonClassName } from '../ui/Button';
import styles from './AuthPages.module.css';

export function NotFound() {
  return (
    <main className={styles.main}>
      <section className={styles.card} aria-labelledby="not-found-title">
        <h1 id="not-found-title">Page not found</h1>
        <p className={styles.intro}>There is nothing at this address.</p>
        <Link to="/" className={buttonClassName('primary', 'lg', styles.full)}>
          Go to the {BRAND.name} home page
        </Link>
      </section>
    </main>
  );
}
