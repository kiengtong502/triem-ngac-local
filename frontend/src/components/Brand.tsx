import { Link } from 'react-router';
import BrandMark from './BrandMark';

export function Brand({ to = '/' }: { to?: string }) {
  return (
    <Link to={to} className="brand-link">
      <BrandMark />
      <span>TRIẾM NGẶC</span>
    </Link>
  );
}
