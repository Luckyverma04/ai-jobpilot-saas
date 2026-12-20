import { Construction } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

interface UpcomingModulePageProps {
  title: string;
  phase: string;
  description: string;
}

export function UpcomingModulePage({ title, phase, description }: UpcomingModulePageProps) {
  return (
    <div className="mx-auto max-w-2xl rounded-3xl border border-border bg-card/60 p-6 backdrop-blur-md">
      <Card>
        <CardHeader>
          <div className="mb-2 flex h-10 w-10 items-center justify-center rounded-lg bg-primary/10 text-primary">
            <Construction className="h-5 w-5" />
          </div>
          <CardTitle>
            {title} ({phase})
          </CardTitle>
          <CardDescription>{description}</CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild variant="outline">
            <Link to="/">Return to Dashboard</Link>
          </Button>
        </CardContent>
      </Card>
    </div>
  );
}
