<?php

use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        Schema::create('schedule_data', function (Blueprint $table) {
            $table->id();

            //schedule_id
            $table->unsignedBigInteger("schedule_id");

            //type //search, pdp
            $table->string("type");

            $table->integer("client_id");

            //pending, runnging, complete
            $table->string("status");

            //total success
            $table->integer("total_success");

            //total fail
            $table->integer("total_fail");

            //total success
            $table->integer("total_success");

            //total
            $table->integer("total");

            $table->timestamps();
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('schedule_data');
    }
};
